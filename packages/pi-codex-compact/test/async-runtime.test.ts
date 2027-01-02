import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { zstdDecompressSync } from "node:zlib";
import { InMemoryCredentialStore, type Model, type Provider } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { test } from "vitest";
import { latestCheckpoint } from "../src/checkpoint.js";
import { createCodexCompactExtension } from "../src/codex-compact.js";
import type { JsonObject } from "../src/protocol.js";
import { DEFAULT_CODEX_COMPACT_SETTINGS } from "../src/settings.js";
import { interceptCodexSockets, type SocketRequest } from "./codex-socket.js";

const model: Model<"openai-codex-responses"> = {
  id: "codex-async-fixture",
  name: "Codex async fixture",
  api: "openai-codex-responses",
  provider: "openai-codex",
  baseUrl: "https://codex-fixture.invalid/backend-api",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 272_000,
  maxTokens: 10_000,
};
const apiKey = `header.${Buffer.from(
  JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture-account" } }),
).toString("base64url")}.signature`;

const prefix = "Retained prefix";
const snapshot = "Snapshot boundary";
const tool = {
  type: "function_call",
  id: "fc_suffix",
  call_id: "call_suffix",
  name: "inspect_suffix",
  arguments: "{}",
};
const result = "Distinct suffix tool result";
const suffix = "Check the suffix tool.";
const last = `Last suffix ${"data ".repeat(40)}end`;
const queued = "Queued follow-up after the threshold";

function requestBody(init?: RequestInit): { model: string; input: JsonObject[] } {
  const body = init?.body;
  if (new Headers(init?.headers).get("content-encoding") === "zstd") {
    assert.ok(body instanceof Uint8Array);
    return JSON.parse(zstdDecompressSync(body).toString("utf8"));
  }
  assert.equal(typeof body, "string");
  return JSON.parse(String(body));
}

function checkpoint(id: string) {
  return { type: "compaction", id: `cmp_${id}`, encrypted_content: `opaque-${id}` };
}

function user(text: string) {
  return { role: "user", content: [{ type: "input_text", text }] };
}

function assistant(id: string) {
  return {
    type: "message",
    id: `msg_${id}`,
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: `Answer ${id}`, annotations: [] }],
  };
}

function frames(id: string, total: number, kind: "tool" | "text" | "compact", call = tool) {
  const item = assistant(id);
  const output_index = kind === "compact" ? 1 : 0;
  const events =
    kind === "tool"
      ? [
          { type: "response.output_item.added", output_index, item: { ...call, arguments: "" } },
          { type: "response.function_call_arguments.delta", output_index, delta: call.arguments },
          { type: "response.output_item.done", output_index, item: call },
        ]
      : [
          ...(kind === "compact" ? [{ type: "response.output_item.done", output_index: 0, item: checkpoint(id) }] : []),
          { type: "response.output_item.added", output_index, item: { ...item, content: [] } },
          { type: "response.content_part.added", output_index, content_index: 0, part: item.content[0] },
          { type: "response.output_item.done", output_index, item },
        ];
  const completed = {
    type: "response.completed",
    response: {
      id: `resp_${id}`,
      status: "completed",
      output: events.filter((event) => event.type === "response.output_item.done").map((event) => event.item),
      usage: { input_tokens: total - 3, output_tokens: 3, total_tokens: total },
    },
  };
  return { events, completed };
}

function response(id: string, total: number, kind: "tool" | "text" | "compact", release?: Promise<void>) {
  const { events, completed } = frames(id, total, kind);
  // The HTTP response is already open. Receiving an item is not sufficient to
  // install a checkpoint: the stream must finish and report its usage first.
  const stream = new ReadableStream({
    async start(controller) {
      for (const event of events) controller.enqueue(Buffer.from(`data: ${JSON.stringify(event)}\n\n`));
      await release;
      controller.enqueue(Buffer.from(`data: ${JSON.stringify(completed)}\n\n`));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

async function codexRuntime(directory: string) {
  const credentials = new InMemoryCredentialStore();
  await credentials.modify(model.provider, async () => ({
    type: "oauth",
    access: apiKey,
    refresh: "unused",
    expires: Date.now() + 60 * 60 * 1000,
    accountId: "fixture-account",
  }));
  return ModelRuntime.create({
    credentials,
    modelsPath: null,
    modelsStorePath: join(directory, "models-store.json"),
    refreshOnCreate: false,
  });
}

async function runtime(directory: string, fixtureFetch: typeof fetch) {
  const modelRuntime = await codexRuntime(directory);
  const specifier = "@earendil-works/pi-ai/providers/openai-codex";
  const { openaiCodexProvider } = (await import(specifier)) as { openaiCodexProvider(): Provider };
  const native = openaiCodexProvider();
  const signals: (AbortSignal | undefined)[] = [];
  modelRuntime.registerNativeProvider({
    ...native,
    stream(m, context, options) {
      if (!options?.fetch || options.transport !== "sse") throw new Error("Expected the isolated SSE transport");
      signals.push(options.signal);
      return native.stream(m, context, options);
    },
    streamSimple: (m, context, options) =>
      native.streamSimple(m, context, { ...options, transport: "sse", maxRetries: 0, fetch: fixtureFetch }),
  });
  return { modelRuntime, signals };
}

for (const [scenario, decision] of [
  ["disabled", undefined],
  ["ready", "ready"],
  ["pending", "waited"],
  ["failed", "foreground_failed"],
  ["switched", "foreground_no_job"],
  ["tree ready", "ready"],
  ["tree pending", "waited"],
] as const) {
  test(`real Pi Remote V2: ${scenario} background compaction`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-codex-async-"));
    let session: AgentSession | undefined;
    const trace: string[] = [];
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const accounted = Promise.withResolvers<void>();
    const before = Promise.withResolvers<void>();
    const foreground = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const turns: string[] = [];
    const ordinary: JsonObject[][] = [];
    const compactions: ReturnType<typeof requestBody>[] = [];
    const tree = scenario.startsWith("tree");
    const enabled = scenario !== "disabled";
    const adopted = decision === "ready" || decision === "waited";
    const pending = decision === "waited" || scenario === "failed";
    const bills = tree ? [11, 23] : adopted || scenario === "failed" ? [23] : [];
    const trigger = { type: "compaction_trigger" };
    // The tree trace starts above 70%; the other traces cross 65% on turn 2.
    const totals = [tree ? 190_401 : 176_799, tree ? 226_058 : 176_800, 210_000, 230_000, 258_000, 20];
    let cut: string | undefined;
    try {
      const fixtureFetch: typeof fetch = async (_url, init) => {
        const body = requestBody(init);
        if (body.input.at(-1)?.type !== "compaction_trigger") {
          if (tree && turns.length === 1) {
            trace.push("abandoned");
            return response("abandoned", 200_000, "text");
          }
          ordinary.push(body.input);
          trace.push(`ordinary ${ordinary.length}`);
          return response(
            String(ordinary.length),
            totals[ordinary.length - 1] ?? 20,
            ordinary.length === 3 ? "tool" : "text",
          );
        }
        compactions.push(body);
        if (!cut) {
          if (tree && compactions.length === 1) {
            trace.push("original");
            return response("original", 11, "compact");
          }
          trace.push("background");
          started.resolve();
          // A completed stream without a checkpoint is invalid, but still billable.
          return response("background", 23, scenario === "failed" ? "text" : "compact", release.promise);
        }
        trace.push("foreground");
        foreground.resolve();
        return response("foreground", 41, "compact", adopted ? undefined : finish.promise);
      };
      const { modelRuntime, signals } = await runtime(directory, fixtureFetch);
      const state = {
        kind: "loaded" as const,
        path: join(directory, "pi-codex-compact.json"),
        settings: {
          ...DEFAULT_CODEX_COMPACT_SETTINGS,
          maxRetries: 0,
          modelAsyncCompactThresholdPercent: tree ? 70 : 65,
        },
        document: {},
      };
      const settingsManager = SettingsManager.inMemory({
        compaction: { enabled: true, reserveTokens: tree ? 32_768 : 15_000, keepRecentTokens: 32 },
        retry: { enabled: false },
      });
      const sessionManager = SessionManager.inMemory(directory);
      const resourceLoader = new DefaultResourceLoader({
        cwd: directory,
        agentDir: directory,
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        agentsFilesOverride: () => ({ agentsFiles: [] }),
        extensionFactories: [
          (pi) => {
            pi.registerTool({
              name: "inspect_suffix",
              label: "Inspect suffix",
              description: "Inspect suffix",
              parameters: Type.Object({}),
              async execute() {
                trace.push("tool");
                return { content: [{ type: "text", text: result }], details: {} };
              },
            });
            pi.on("turn_end", (event, ctx) => {
              const leaf = ctx.sessionManager.getBranch().at(-1);
              turns.push(event.messageEntryId);
              trace.push(
                leaf?.type === "message" && leaf.message.role === "toolResult"
                  ? "tool persisted"
                  : `turn ${ctx.getContextUsage()?.tokens}`,
              );
            });
            pi.on("session_tree", () => {
              trace.push("tree");
            });
            pi.on("session_before_compact", async (event) => {
              trace.push(`before ${event.reason}`);
              cut = event.preparation.firstKeptEntryId;
              await session?.followUp(queued);
              before.resolve();
            });
            pi.on("session_compact", (event, ctx) => {
              const saved = ctx.sessionManager.getBranch().at(-1)?.id === event.compactionEntry.id;
              trace.push(saved ? `committed ${event.reason}` : "missing commit");
            });
          },
          createCodexCompactExtension({
            fetch: fixtureFetch,
            settingsRuntime: {
              get: () => state,
              reload: async () => {
                state.settings.asyncCompaction = enabled;
                return state;
              },
              update: async () => state,
              flush: async () => {},
            },
          }),
        ],
      });
      await resourceLoader.reload();
      assert.deepEqual(resourceLoader.getExtensions().errors, []);
      ({ session } = await createAgentSession({
        cwd: directory,
        agentDir: directory,
        modelRuntime,
        model,
        resourceLoader,
        settingsManager,
        sessionManager,
        tools: ["inspect_suffix"],
      }));
      await session.bindExtensions({ mode: "print" });
      session.subscribe((event) => {
        if (event.type === "entry_appended" && event.entry.type === "usage") {
          trace.push(`usage ${event.entry.usage.totalTokens}`);
          if (event.entry.usage.totalTokens === 23) accounted.resolve();
        }
      });

      await session.prompt(prefix);
      if (tree) {
        await setImmediate(); // Let the original candidate settle before abandoning a real turn.
        assert.equal(trace.at(-1), "usage 11");
        assert.deepEqual(compactions[0].input, [...ordinary[0], assistant("1"), trigger]);
        await session.prompt("Abandon this branch");
        assert.equal((await session.navigateTree(turns[0], { summarize: false })).cancelled, false);
        assert.equal(sessionManager.getLeafId(), turns[0]);
        assert.equal(signals[0]?.aborted, true);
      }
      assert.equal(compactions.length, tree ? 1 : 0);
      await session.prompt(snapshot);
      const snapshotId = turns.at(-1);
      // A missed rearm must reach Pi's foreground fallback, not hang waiting for a start.
      if (enabled) await Promise.race([started.promise, setImmediate()]);
      const signal = signals.at(-1);
      // This entire tool loop must finish while the background response is held.
      await session.prompt(suffix);
      assert.equal(ordinary.length, 4);
      if (decision === "ready") {
        release.resolve();
        await Promise.race([accounted.promise, setImmediate()]);
        await setImmediate(); // Drain the stream inspection and candidate completion jobs.
      }
      if (scenario === "switched") {
        await session.setModel({ ...model, id: "codex-switched", baseUrl: "https://switched.invalid/backend-api" });
        assert.equal(signal?.aborted, true);
        release.resolve(); // Even a late success from the old route must not be adopted.
      }
      const threshold = session.prompt(last);
      if (pending) {
        await Promise.race([before.promise, threshold]);
        await setImmediate(); // Let all runnable hook work finish, without releasing the provider.
        assert.equal(session.isCompacting, true);
        assert.equal(trace.at(-1), "before threshold");
        assert.equal(signal?.aborted, false);
        release.resolve();
      }
      if (!adopted) {
        await Promise.race([foreground.promise, threshold]);
        assert.equal(session.isCompacting, true);
        assert.equal(trace.at(-1), "foreground");
        finish.resolve();
      }
      await threshold;
      assert.deepEqual(trace, [
        "ordinary 1",
        `turn ${totals[0]}`,
        ...(tree ? ["original", "usage 11", "abandoned", "turn 200000", "tree"] : []),
        "ordinary 2",
        `turn ${totals[1]}`,
        ...(enabled ? ["background"] : []),
        "ordinary 3",
        "tool",
        "tool persisted",
        "ordinary 4",
        "turn 230000",
        ...(decision === "ready" ? ["usage 23"] : []),
        "ordinary 5",
        "turn 258000",
        "before threshold",
        ...(pending ? ["usage 23"] : []),
        ...(!adopted ? ["foreground"] : []),
        "committed threshold",
        "ordinary 6",
        "turn 20",
      ]);
      const branch = sessionManager.getBranch();
      const installed = latestCheckpoint(branch);
      assert.ok(installed);
      const { entry, details } = installed;
      assert.equal(entry.fromHook, true);
      assert.equal(entry.tokensBefore, 258_000);
      assert.equal(entry.usage?.totalTokens, adopted ? undefined : 41);
      assert.equal(details.version, adopted ? 4 : 3);
      assert.equal(details.compactedThroughEntryId, adopted ? snapshotId : undefined);
      // Pi bills the abandoned branch too, but only the replacement is on the active branch.
      const usage = sessionManager.getEntries().filter((e) => e.type === "usage");
      assert.deepEqual(
        usage.map((e) => [e.kind, e.provider, e.model, e.usage.totalTokens]),
        bills.map((tokens) => ["codex-compact:async", model.provider, model.id, tokens]),
      );
      assert.deepEqual(
        branch.filter((e) => e.type === "usage"),
        usage.slice(-1),
      );
      assert.equal(
        session.getSessionStats().tokens.total,
        [...totals, ...bills].reduce((a, b) => a + b) + (tree ? 200_000 : 0) + (adopted ? 0 : 41),
      );

      const backgrounds = tree ? 2 : enabled ? 1 : 0;
      assert.equal(compactions.length, backgrounds + (adopted ? 0 : 1));
      assert.equal(signals.length, compactions.length);
      if (enabled) assert.deepEqual(compactions[backgrounds - 1].input, [...ordinary[2].slice(0, -1), trigger]);
      if (!adopted) {
        assert.equal(compactions.at(-1)?.model, scenario === "switched" ? "codex-switched" : model.id);
        assert.deepEqual(compactions.at(-1)?.input, [...ordinary[4], assistant("5"), trigger]);
      } else {
        // Pi would keep only the final turn; the installed cut must reach back
        // past the tool exchange to the first user message outside the snapshot.
        const boundary = branch.findIndex((e) => e.id === snapshotId);
        assert.equal(entry.firstKeptEntryId, branch[boundary + 1].id);
        assert.notEqual(entry.firstKeptEntryId, cut);
      }
      const retained = [
        user(prefix),
        user(snapshot),
        ...(!adopted ? [user(suffix), user(last)] : []),
        checkpoint(adopted ? "background" : "foreground"),
      ];
      assert.deepEqual(details.replacementHistory, retained);
      const tail = [
        user(suffix),
        { ...tool, status: "completed" },
        { type: "function_call_output", call_id: tool.call_id, output: result },
        assistant("4"),
        user(last),
        assistant("5"),
      ];
      assert.deepEqual(
        ordinary[5].filter((item) => item.role !== "developer"),
        [...retained, ...(adopted ? tail : []), user(queued)],
      );
      assert.ok(entry.details);
      if (enabled) assert.equal(entry.details.asyncDecision, decision);
      else assert.equal(Object.hasOwn(entry.details, "asyncDecision"), false);
    } finally {
      release.resolve();
      finish.resolve();
      session?.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });
}

for (const bridge of [false, true]) {
  for (const decision of ["ready", "waited"]) {
    test(`real Pi compressed images: ${bridge ? "API-key bridge" : "builtin"}, ${decision}`, async () => {
      const directory = await mkdtemp(join(tmpdir(), "pi-codex-images-"));
      const ordinary: SocketRequest[] = [];
      const compactions: SocketRequest[] = [];
      let atThreshold = false;
      const before = Promise.withResolvers<void>();
      const usage = Promise.withResolvers<void>();
      const start = Promise.withResolvers<void>();
      const totals = [126_000, 190_627, 210_000, 230_000, 242_738, 20, 30];
      const firstCall = { ...tool, id: "fc_first", call_id: "call_first" };
      const wire = interceptCodexSockets((request) => {
        const { body, socket } = request;
        if (body.input.at(-1)?.type === "compaction_trigger") {
          compactions.push(request);
          if (atThreshold || compactions.length > 1) {
            const { events, completed } = frames("foreground", 41, "compact");
            socket.reply(...events, completed);
          } else start.resolve();
          return;
        }
        const n = ordinary.push(request);
        const { events, completed } = frames(
          String(n),
          totals[n - 1],
          n === 1 || n === 3 ? "tool" : "text",
          n === 1 ? firstCall : tool,
        );
        socket.reply(...events, {
          ...completed,
          response: { ...completed.response, image: { context_compression: "enabled" } },
        });
      });
      const images = (sizes: number[]) =>
        sizes.map((size, i) => ({
          type: "image" as const,
          mimeType: "image/png",
          data: String.fromCharCode(65 + i).repeat(size),
        }));
      const early = images(Array(8).fill(12));
      const later = images([264_064, 392_516, 1_225_680]);
      let calls = 0;
      let session: AgentSession | undefined;
      const modelRuntime = await codexRuntime(directory);
      try {
        if (bridge) modelRuntime.registerProvider(model.provider, { apiKey });
        const settingsManager = SettingsManager.inMemory({
          compaction: { enabled: true, reserveTokens: 32_768, keepRecentTokens: 40_000 },
          transport: "websocket",
          images: { autoResize: false },
          retry: { enabled: false, provider: { maxRetries: 0 } },
        });
        const sessionManager = SessionManager.inMemory(directory);
        const state = {
          kind: "loaded" as const,
          path: join(directory, "pi-codex-compact.json"),
          document: {},
          settings: {
            ...DEFAULT_CODEX_COMPACT_SETTINGS,
            asyncCompaction: true,
            modelAsyncCompactThresholdPercent: 70,
            maxRetries: 0,
          },
        };
        const resourceLoader = new DefaultResourceLoader({
          cwd: directory,
          agentDir: directory,
          settingsManager,
          noExtensions: true,
          noSkills: true,
          noPromptTemplates: true,
          noThemes: true,
          agentsFilesOverride: () => ({ agentsFiles: [] }),
          extensionFactories: [
            (pi) => {
              pi.registerTool({
                name: tool.name,
                label: "Inspect",
                description: "Inspect",
                parameters: Type.Object({}),
                async execute() {
                  return {
                    content: calls++ === 0 ? [{ type: "text", text: "a".repeat(160_000) }, ...early] : later,
                    details: {},
                  };
                },
              });
              pi.on("session_before_compact", async () => {
                atThreshold = true;
                await session?.followUp(queued);
                before.resolve();
              });
            },
            createCodexCompactExtension({
              settingsRuntime: {
                get: () => state,
                reload: async () => state,
                update: async () => state,
                flush: async () => {},
              },
            }),
          ],
        });
        await resourceLoader.reload();
        ({ session } = await createAgentSession({
          cwd: directory,
          agentDir: directory,
          modelRuntime,
          resourceLoader,
          settingsManager,
          sessionManager,
          model: { ...model, input: ["text", "image"], baseUrl: "https://chatgpt.com/backend-api" },
          tools: [tool.name],
        }));
        await session.bindExtensions({ mode: "print" });
        session.subscribe((event) => {
          if (event.type === "entry_appended" && event.entry.type === "usage") usage.resolve();
        });
        await session.prompt(prefix);
        await start.promise;
        assert.equal(ordinary.length, 2);
        await session.prompt(suffix);
        assert.equal(ordinary.length, 4);
        assert.equal(calls, 2);
        const background = compactions[0];
        assert.equal(background.socket.readyState, 1);
        const finish = () => {
          const { events, completed } = frames("background", 23, "compact");
          background.socket.reply(...events, completed);
        };
        if (decision === "ready") {
          finish();
          await usage.promise;
          await setImmediate();
        }
        const threshold = session.prompt(last);
        if (decision === "waited") {
          await Promise.race([before.promise, threshold]);
          await setImmediate();
          assert.equal(session.isCompacting, true);
          assert.equal(compactions.length, 1);
          finish();
        }
        await threshold;
        const branch = sessionManager.getBranch();
        const installed = latestCheckpoint(branch);
        assert.ok(installed);
        const { entry } = installed;
        assert.ok(entry.details);
        assert.equal(entry.details.asyncDecision, decision);
        assert.equal(entry.tokensBefore, 242_738);
        assert.equal(entry.details.version, 4);
        assert.equal(branch.filter((e) => e.type === "compaction").length, 1);
        assert.deepEqual(
          branch.filter((e) => e.type === "usage").map((e) => [e.kind, e.usage.totalTokens]),
          [["codex-compact:async", 23]],
        );
        assert.equal(entry.usage, undefined);
        assert.equal(background.socket.url, "wss://chatgpt.com/backend-api/codex/responses");
        assert.equal(ordinary[0].socket.headers.get("session-id"), sessionManager.getSessionId());
        assert.ok(background.socket.headers.has("session-id"));
        assert.notEqual(background.socket.headers.get("session-id"), sessionManager.getSessionId());
        assert.equal(background.socket.readyState, 3);
        assert.ok(ordinary.every(({ socket }) => socket === ordinary[0].socket && socket !== background.socket));
        assert.equal(background.body.prompt_cache_key, sessionManager.getSessionId());
        assert.equal(background.body.previous_response_id, undefined);
        assert.deepEqual(background.body.tools, ordinary[2].body.tools);
        assert.deepEqual(background.body.input, [
          ...ordinary[2].body.input.slice(0, -1),
          { type: "compaction_trigger" },
        ]);
        assert.equal(JSON.stringify(background.body.input).match(/input_image/g)?.length, 8);
        await session.reload();
        await session.prompt("After reload");
        for (const index of [5, 6]) {
          const input = ordinary[index].body.input;
          assert.equal(input.filter((i) => i.type === "compaction").length, 1);
          const outputs = input.filter((i) => i.type === "function_call_output");
          assert.deepEqual(
            outputs.map((i) => i.call_id),
            [tool.call_id],
          );
          assert.deepEqual(
            input.filter((i) => i.type === "function_call").map((i) => i.call_id),
            [tool.call_id],
          );
          assert.deepEqual(
            (outputs[0].output as JsonObject[]).map((i) => i.image_url),
            later.map((i) => `data:image/png;base64,${i.data}`),
          );
          assert.deepEqual(
            input
              .filter((i) => i.role === "user")
              .slice(1)
              .map((i) => (i.content as JsonObject[])[0].text),
            [suffix, last, queued, ...(index === 6 ? ["After reload"] : [])],
          );
        }
        assert.equal(compactions.length, 1);
        assert.equal(wire.http.mock.calls.length, 0);
      } finally {
        session?.dispose();
        modelRuntime.dispose();
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
}
