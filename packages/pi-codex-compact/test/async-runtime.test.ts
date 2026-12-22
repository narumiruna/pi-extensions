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

// Keep the text small. The mock provider reports exact usage on either side of
// 65% of 272k, then over Pi's independent 272k - 15k threshold on request 5.
const totals = [176_799, 176_800, 210_000, 230_000, 258_000, 20];
const below = "Below the threshold";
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

function response(id: string, total: number, kind: "tool" | "text" | "compact", release?: Promise<void>) {
  const item = assistant(id);
  const output_index = kind === "compact" ? 1 : 0;
  const events =
    kind === "tool"
      ? [
          { type: "response.output_item.added", output_index, item: { ...tool, arguments: "" } },
          { type: "response.function_call_arguments.delta", output_index, delta: tool.arguments },
          { type: "response.output_item.done", output_index, item: tool },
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

async function runtime(directory: string, fixtureFetch: typeof fetch) {
  const credentials = new InMemoryCredentialStore();
  await credentials.modify(model.provider, async () => ({
    type: "oauth",
    access: apiKey,
    refresh: "unused",
    expires: Date.now() + 60 * 60 * 1000,
    accountId: "fixture-account",
  }));
  const modelRuntime = await ModelRuntime.create({
    credentials,
    modelsPath: null,
    modelsStorePath: join(directory, "models-store.json"),
    refreshOnCreate: false,
  });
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

for (const scenario of ["disabled", "ready", "pending", "failed", "switched"] as const) {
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
    const ordinary: JsonObject[][] = [];
    const compactions: ReturnType<typeof requestBody>[] = [];
    const enabled = scenario !== "disabled";
    const adopted = scenario === "ready" || scenario === "pending";
    const billed = adopted || scenario === "failed";
    let cut: string | undefined;
    try {
      const fixtureFetch: typeof fetch = async (_url, init) => {
        const body = requestBody(init);
        if (body.input.at(-1)?.type !== "compaction_trigger") {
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
        settings: { ...DEFAULT_CODEX_COMPACT_SETTINGS, maxRetries: 0 },
        document: {},
      };
      const settingsManager = SettingsManager.inMemory({
        compaction: { enabled: true, reserveTokens: 15_000, keepRecentTokens: 32 },
        retry: { enabled: false },
      });
      const sessionManager = SessionManager.inMemory(directory);
      const turns: string[] = [];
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
          accounted.resolve();
        }
      });

      await session.prompt(below);
      assert.equal(compactions.length, 0);
      await session.prompt(snapshot);
      if (enabled) await started.promise;
      const signal = signals[0];
      // This entire tool loop must finish while the background response is held.
      await session.prompt(suffix);
      assert.equal(ordinary.length, 4);
      assert.equal(compactions.length, enabled ? 1 : 0);
      if (scenario === "ready") {
        release.resolve();
        await accounted.promise;
        await setImmediate(); // Drain the stream inspection and candidate completion jobs.
      }
      if (scenario === "switched") {
        await session.setModel({ ...model, id: "codex-switched", baseUrl: "https://switched.invalid/backend-api" });
        assert.equal(signal?.aborted, true);
        release.resolve(); // Even a late success from the old route must not be adopted.
      }
      const threshold = session.prompt(last);
      if (scenario === "pending" || scenario === "failed") {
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
        "turn 176799",
        "ordinary 2",
        "turn 176800",
        ...(enabled ? ["background"] : []),
        "ordinary 3",
        "tool",
        "tool persisted",
        "ordinary 4",
        "turn 230000",
        ...(scenario === "ready" ? ["usage 23"] : []),
        "ordinary 5",
        "turn 258000",
        "before threshold",
        ...(scenario === "pending" || scenario === "failed" ? ["usage 23"] : []),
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
      assert.equal(details.compactedThroughEntryId, adopted ? turns[1] : undefined);
      const usage = branch.filter((e) => e.type === "usage");
      assert.deepEqual(
        usage.map((e) => [e.provider, e.model, e.usage.totalTokens]),
        billed ? [[model.provider, model.id, 23]] : [],
      );
      assert.equal(
        session.getSessionStats().tokens.total,
        totals.reduce((a, b) => a + b) + (billed ? 23 : 0) + (adopted ? 0 : 41),
      );

      assert.equal(signals.length, compactions.length);
      const trigger = { type: "compaction_trigger" };
      if (enabled) assert.deepEqual(compactions[0].input, [...ordinary[2].slice(0, -1), trigger]);
      if (!adopted) {
        assert.equal(compactions.at(-1)?.model, scenario === "switched" ? "codex-switched" : model.id);
        assert.deepEqual(compactions.at(-1)?.input, [...ordinary[4], assistant("5"), trigger]);
      } else {
        // Pi would keep only the final turn; the installed cut must reach back
        // past the tool exchange to the first user message outside the snapshot.
        const boundary = branch.findIndex((e) => e.id === turns[1]);
        assert.equal(entry.firstKeptEntryId, branch[boundary + 1].id);
        assert.notEqual(entry.firstKeptEntryId, cut);
      }
      const retained = [
        user(below),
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
    } finally {
      release.resolve();
      finish.resolve();
      session?.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
