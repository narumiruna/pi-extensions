import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import {
  type AssistantMessage,
  type Context,
  getCurrentSystemPrompt,
  InMemoryCredentialStore,
  type Model,
  normalizeContext,
  PI_AI_VERSION,
  type Provider,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { test } from "vitest";
import { RECOVERY_INSTRUCTION, summarizeCheckpoint } from "../src/checkpoint-recovery.js";
import { createCodexCompactExtension } from "../src/codex-compact.js";
import { COMPACTION_MAINTENANCE_MESSAGE } from "../src/context-management.js";
import { type JsonObject, rewriteCheckpointMarker } from "../src/protocol.js";
import { requestRemoteCompaction } from "../src/remote.js";
import { DEFAULT_CODEX_COMPACT_SETTINGS } from "../src/settings.js";

// Choose a wire contract from the resolved SDK version, never from the payload under test.
const sdkVersion: string = PI_AI_VERSION;
const hasDeveloperPrefix = !sdkVersion.startsWith("1.5.");
const effortMode = !hasDeveloperPrefix ? "request-only" : sdkVersion === "1.6.0" ? "per-turn" : "on-change";
type Effort = "low" | "high";
const systemPrompt = "Keep the exact provider-facing system prompt.";
const model: Model<"openai-codex-responses"> = {
  id: "codex-wire-fixture",
  name: "Codex wire fixture",
  api: "openai-codex-responses",
  provider: "openai-codex",
  baseUrl: "https://codex-fixture.invalid/backend-api",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 100_000,
  maxTokens: 10_000,
  compat: { ...(hasDeveloperPrefix ? { supportsMidConvoEffort: true } : {}) },
};
const tools = ["inspect_fixture", "check_fixture"].map((name) => ({
  name,
  description: `Run ${name}.`,
  parameters: Type.Object({ query: Type.String() }),
}));
const apiKey = `header.${Buffer.from(
  JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture-account" } }),
).toString("base64url")}.signature`;
const sessionId = "codex-wire-session";
const marker = "Synthetic checkpoint marker";
const checkpoint = { type: "compaction", id: "cmp_previous", encrypted_content: "opaque-previous" };
const nextCheckpoint = { type: "compaction", id: "cmp_next", encrypted_content: "opaque-next" };
const priorCheckpoint = { marker, replacementHistory: [checkpoint] };
const usage = { input_tokens: 20, output_tokens: 3, total_tokens: 23 };

async function nativeProvider(): Promise<Provider> {
  const specifier = "@earendil-works/pi-ai/providers/openai-codex";
  const { openaiCodexProvider } = (await import(specifier)) as { openaiCodexProvider(): Provider };
  return openaiCodexProvider();
}

function user(content: string): Context["messages"][number] {
  return { role: "user", content, timestamp: 1 };
}

function context(messages: Context["messages"]) {
  return normalizeContext({ systemPrompt, messages, tools });
}

function requestBody(init: RequestInit | undefined): JsonObject {
  const body = init?.body;
  if (new Headers(init?.headers).get("content-encoding") === "zstd") {
    assert.ok(body instanceof Uint8Array);
    return JSON.parse(zstdDecompressSync(body).toString("utf8"));
  }
  assert.equal(typeof body, "string");
  return JSON.parse(String(body));
}

function userInput(text: string) {
  return { role: "user", content: [{ type: "input_text", text }] };
}

function effort(level: Effort) {
  return { type: "configuration_update", reasoning: { effort: level } };
}

function textResponse(id: string, compaction = false, inputTokens = 20) {
  const item = {
    type: "message",
    id: `msg_${id}`,
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "Continue the fixture.", annotations: [] }],
  };
  const outputIndex = compaction ? 1 : 0;
  const events = [
    ...(compaction ? [{ type: "response.output_item.done", output_index: 0, item: nextCheckpoint }] : []),
    { type: "response.output_item.added", output_index: outputIndex, item: { ...item, content: [] } },
    { type: "response.content_part.added", output_index: outputIndex, content_index: 0, part: item.content[0] },
    { type: "response.output_item.done", output_index: outputIndex, item },
    {
      type: "response.completed",
      response: {
        id: `resp_${id}`,
        status: "completed",
        output: compaction ? [nextCheckpoint, item] : [item],
        usage: { ...usage, input_tokens: inputTokens, total_tokens: inputTokens + usage.output_tokens },
      },
    },
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function inputOf(body: JsonObject): JsonObject[] {
  assert.ok(Array.isArray(body.input));
  return body.input;
}

function assertInstructions(body: JsonObject) {
  if (hasDeveloperPrefix) {
    const input = inputOf(body);
    assert.equal(Object.hasOwn(body, "instructions"), false);
    assert.deepEqual(input[0], { role: "developer", content: systemPrompt });
    assert.equal(input.filter((item) => item.role === "developer").length, 1);
  } else {
    assert.equal(body.instructions, systemPrompt);
    assert.equal(
      inputOf(body).some((item) => item.role === "developer"),
      false,
    );
  }
}

function assertTools(body: JsonObject, baseline?: unknown) {
  assert.ok(Array.isArray(body.tools));
  assert.deepEqual(
    body.tools.map((tool) => tool.name),
    tools.map((tool) => tool.name),
  );
  if (baseline) assert.deepEqual(body.tools, baseline);
}

function assertPrefix(baseline: JsonObject, next: JsonObject) {
  assertInstructions(baseline);
  assertInstructions(next);
  const before = inputOf(baseline);
  const after = inputOf(next);
  assert.ok(after.length > before.length);
  assert.deepEqual(after.slice(0, before.length), before);
  assertTools(baseline);
  assertTools(next, baseline.tools);
}

async function ordinary(
  provider: Provider,
  messages: Context["messages"],
  reasoning: Effort,
  id: string,
  replay = false,
): Promise<{ body: JsonObject; answer: AssistantMessage }> {
  const requests: JsonObject[] = [];
  const answer = await provider
    .streamSimple(model, context(messages), {
      apiKey,
      sessionId,
      reasoning,
      transport: "sse",
      maxRetries: 0,
      onPayload: replay
        ? (payload) => rewriteCheckpointMarker(payload, marker, priorCheckpoint.replacementHistory)
        : undefined,
      fetch: async (_url, init) => {
        requests.push(requestBody(init));
        return textResponse(id);
      },
    })
    .result();
  assert.equal(answer.stopReason, "stop", answer.errorMessage ?? "Fixture did not complete");
  assert.equal(requests.length, 1);
  return { body: requests[0], answer };
}

for (const override of [
  "different",
  "equal",
  "empty",
  "none",
  "projected",
  "projected-once",
  "projected-head-only",
  "projected-switch",
  "superseded",
  "folded",
  "legacy",
]) {
  test(`Remote V2 automatic compaction matches Pi's run-only prompt layout: ${override}`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-codex-run-prompt-"));
    let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
    try {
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
      const requests: JsonObject[] = [];
      const fixtureFetch: typeof fetch = async (_input, init) => {
        const body = requestBody(init);
        requests.push(body);
        return textResponse(
          String(requests.length),
          inputOf(body).at(-1)?.type === "compaction_trigger",
          requests.length === 2 ? 90_000 : 20,
        );
      };
      const native = await nativeProvider();
      modelRuntime.registerNativeProvider({
        ...native,
        streamSimple: (m, context, options) =>
          native.streamSimple(m, context, { ...options, transport: "sse", maxRetries: 0, fetch: fixtureFetch }),
      });
      const sessionModel = {
        ...model,
        compat: {
          ...model.compat,
          supportsMidConvoSystemMessages: override !== "folded" && override !== "projected-head-only",
          supportsAdditionalTools: true,
        },
      };
      if (override === "projected-switch") await modelRuntime.refresh({ allowNetwork: false });
      const state = {
        kind: "loaded" as const,
        path: join(directory, "pi-codex-compact.json"),
        settings: { ...DEFAULT_CODEX_COMPACT_SETTINGS, protocol: "remote-v2" as const },
        document: {},
      };
      const settingsManager = SettingsManager.inMemory({
        compaction: { enabled: true, reserveTokens: 15_000, keepRecentTokens: 128 },
        retry: { enabled: false },
      });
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
            if (override === "folded" || override === "legacy") {
              // A legacy context replacement makes Pi fold the system updates into the head.
              pi.on("context", ({ messages }) => {
                if (requests.length === 1) return { messages: messages.map((message) => ({ ...message })) };
              });
            }
            pi.on("context_with_system", ({ messages }) => {
              const projectOnce = override.startsWith("projected-") || override === "superseded";
              if (override !== "projected" && !(projectOnce && requests.length === 1)) return;
              const [head, ...rest] = messages;
              if (head?.role !== "system") return;
              return {
                messages: [
                  {
                    ...head,
                    timestamp: head.timestamp + 1,
                    content: "Projected preset",
                    sections: { extra: "Projected section" },
                  },
                  ...rest,
                ],
              };
            });
          },
          createCodexCompactExtension({
            fetch: fixtureFetch,
            settingsRuntime: {
              get: () => state,
              reload: async () => state,
              update: async () => state,
              flush: async () => {},
            },
          }),
          (pi) => {
            pi.on("context_with_system", ({ messages }) => {
              if (override !== "superseded" || requests.length !== 1) return;
              const [head, ...rest] = messages;
              if (head?.role === "system") return { messages: [{ ...head, content: "Later hook" }, ...rest] };
            });
            pi.on("before_agent_start", async (event) => {
              if (requests.length !== 1 || override === "projected-head-only") return;
              event.systemPromptOptions.selectedTools = ["ls"];
              event.systemPromptOptions.sections.example = "Updated section";
              if (override === "projected-switch") await pi.setModel({ ...sessionModel, id: "codex-after-switch" });
              if (!["different", "equal", "empty"].includes(override)) return;
              return {
                systemPrompt: override === "equal" ? event.systemPrompt : override === "empty" ? "" : "Run only",
              };
            });
          },
        ],
      });
      await resourceLoader.reload();
      assert.deepEqual(resourceLoader.getExtensions().errors, []);
      const sessionManager = SessionManager.inMemory(directory);
      ({ session } = await createAgentSession({
        cwd: directory,
        agentDir: directory,
        modelRuntime,
        model: sessionModel,
        resourceLoader,
        settingsManager,
        sessionManager,
        tools: ["read", "ls"],
      }));
      await session.bindExtensions({ mode: "print" });
      await session.prompt(`Start ${"data ".repeat(1000)}`);
      await session.prompt(`Continue ${"data ".repeat(600)}`);
      assert.equal(requests.length, 3);
      const work = inputOf(requests[1]);
      const compact = inputOf(requests[2]);
      const prompt = work.find((item) => item.role === "developer" && item.content)?.content;
      if (override.startsWith("projected")) assert.equal(prompt, "Projected preset\n\nProjected section");
      if (override === "projected-switch") {
        assert.equal(requests[1].model, "codex-after-switch");
        assert.equal(requests[2].model, requests[1].model);
      }
      if (override === "folded" || override === "legacy") {
        assert.match(String(prompt), /Updated section/);
        assert.equal(JSON.stringify(compact).match(/Updated section/g)?.length, 1);
      }
      if (override === "different") assert.equal(prompt, "Run only");
      if (override === "equal")
        assert.equal(prompt, getCurrentSystemPrompt(sessionManager.buildSessionContext().messages));
      if (override === "empty") assert.equal(prompt, undefined);
      assert.equal(compact.at(-1)?.type, "compaction_trigger");
      if (override === "superseded") {
        assert.match(JSON.stringify(work), /Later hook/);
        assert.doesNotMatch(JSON.stringify(compact), /Projected preset/);
      } else if (override === "legacy") {
        const initial = inputOf(requests[0]);
        assert.deepEqual(compact.slice(0, initial.length), initial);
      } else {
        assert.deepEqual(compact.slice(0, work.length), work);
      }
      assert.deepEqual(requests[2].tools, requests[1].tools);
      assert.equal(requests[2].prompt_cache_key, sessionManager.getSessionId());
      assert.ok(sessionManager.getBranch().some((entry) => entry.type === "compaction" && entry.fromHook));
      assert.doesNotMatch(JSON.stringify(sessionManager.getBranch()), /Run only/);
      assert.doesNotMatch(JSON.stringify(sessionManager.getBranch()), /Projected preset/);
      await session.prompt(`After settlement ${"data ".repeat(600)}`);
      assert.doesNotMatch(JSON.stringify(requests[3]), /Run only/);
      if (override.startsWith("projected-")) assert.doesNotMatch(JSON.stringify(requests[3]), /Projected preset/);
      const replay = inputOf(requests[3]);
      assert.ok(replay.some((item) => item.type === "compaction"));
      await session.compact();
      if (override === "projected") {
        // An idle manual compact must not reuse a transient prompt from the settled run.
        assert.doesNotMatch(JSON.stringify(requests[4]), /Projected preset/);
      } else {
        assert.deepEqual(inputOf(requests[4]).slice(0, replay.length), replay);
      }
    } finally {
      session?.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });
}

function requestEffort(body: JsonObject) {
  return (body.reasoning as JsonObject).effort;
}

function assertEffort(body: JsonObject, levels: [Effort, ...Effort[]]) {
  const input = inputOf(body);
  const updates = levels.flatMap((level, index) => {
    if (effortMode === "per-turn" || (effortMode === "on-change" && index > 0 && level !== levels[index - 1])) {
      return [{ index, item: effort(level) }];
    }
    return [];
  });
  assert.equal(
    requestEffort(body),
    effortMode === "per-turn" ? "medium" : effortMode === "on-change" ? levels[0] : levels.at(-1),
  );
  assert.deepEqual(
    input.filter((item) => item.type === "configuration_update"),
    updates.map(({ item }) => item),
  );
  for (const { index, item } of updates) {
    if (index === levels.length - 1) {
      assert.deepEqual(input.at(-1), item);
    } else {
      const assistantIndex = input.findIndex((item) => item.id === `msg_${index + 1}`);
      assert.ok(assistantIndex > 0);
      assert.deepEqual(input[assistantIndex - 1], item);
    }
  }
}

function assertCheckpoint(body: JsonObject) {
  const input = inputOf(body);
  assertInstructions(body);
  assert.deepEqual(
    input.filter((item) => item.type === "compaction"),
    [checkpoint],
  );
  assert.deepEqual(input[hasDeveloperPrefix ? 1 : 0], checkpoint);
  assert.equal(JSON.stringify(input).includes(marker), false);
}

test(`Codex ${sdkVersion} preserves ordinary requests, effort changes, and the replay prefix`, async () => {
  const provider = await nativeProvider();
  const initial = [user("Initial task")];
  const firstHigh = await ordinary(provider, initial, "high", "initial-high");
  assertEffort(firstHigh.body, ["high"]);
  const first = await ordinary(provider, initial, "low", "1");
  const history = [...initial, first.answer, user("Follow-up task")];
  const second = await ordinary(provider, history, "low", "2");
  const higher = [...history, second.answer, user("Use higher effort")];
  const changed = await ordinary(provider, higher, "high", "3");
  const reverted = await ordinary(provider, [...higher, changed.answer, user("Return to low effort")], "low", "4");
  assertPrefix(first.body, second.body);
  assertPrefix(second.body, changed.body);
  assertPrefix(changed.body, reverted.body);
  assert.deepEqual(inputOf(first.body)[hasDeveloperPrefix ? 1 : 0], userInput("Initial task"));
  assertEffort(first.body, ["low"]);
  assertEffort(second.body, ["low", "low"]);
  assertEffort(changed.body, ["low", "low", "high"]);
  assertEffort(reverted.body, ["low", "low", "high", "low"]);

  // Compaction replaces the old prefix. Stability starts again at this replay.
  const retained = [user(marker), first.answer, user("Retained task")];
  const replay = await ordinary(provider, retained, "high", "2", true);
  const later = await ordinary(provider, [...retained, replay.answer, user("Next task")], "high", "3", true);
  assertCheckpoint(replay.body);
  assertCheckpoint(later.body);
  assertPrefix(replay.body, later.body);
  assertEffort(replay.body, ["low", "high"]);
  assertEffort(later.body, ["low", "high", "high"]);
});

for (const protocol of ["responses-compact", "remote-v2", "context-management", "recovery"] as const) {
  test(`Codex ${sdkVersion} ${protocol} keeps the prepared replay prefix and its retained effort`, async () => {
    const provider = await nativeProvider();
    const first = await ordinary(provider, [user("Initial task")], "low", "1");
    const retained = [user(marker), first.answer, user("Retained task")];
    const changed = await ordinary(provider, retained, "high", "2", true);
    const messages = [...retained, changed.answer, user("Next task")];
    const baseline = await ordinary(provider, messages, "high", "3", true);
    assertEffort(baseline.body, ["low", "high", "high"]);
    const requests: JsonObject[] = [];
    const request = {
      provider,
      model,
      context: context(messages),
      sessionId,
      protocol: protocol === "recovery" ? "context-management" : protocol,
      profile: "codex-responses-v1",
      thinkingLevel: "high",
      apiKey,
      signal: new AbortController().signal,
      priorCheckpoint,
      maxRetries: 0,
      fetch: async (url, init) => {
        requests.push(requestBody(init));
        if (protocol === "remote-v2") assert.equal(new Headers(init?.headers).get("session-id"), sessionId);
        if (protocol === "responses-compact") {
          assert.match(String(url), /\/responses\/compact$/u);
          return Response.json({ id: "resp_compact", output: [nextCheckpoint], usage });
        }
        assert.match(String(url), /\/responses$/u);
        return textResponse("maintenance", protocol !== "recovery");
      },
    } as const satisfies Parameters<typeof requestRemoteCompaction>[0];
    if (protocol === "recovery") await summarizeCheckpoint(request, { maxTokens: 200 });
    else assert.deepEqual((await requestRemoteCompaction(request)).item, nextCheckpoint);
    assert.equal(requests.length, 1);
    const [body] = requests;
    assertCheckpoint(body);
    if (protocol === "remote-v2") {
      assert.equal(baseline.body.prompt_cache_key, sessionId);
      assert.equal(body.prompt_cache_key, baseline.body.prompt_cache_key);
    }
    const tail =
      protocol === "remote-v2"
        ? [{ type: "compaction_trigger" }]
        : protocol === "context-management"
          ? [userInput(COMPACTION_MAINTENANCE_MESSAGE)]
          : protocol === "recovery"
            ? [userInput(RECOVERY_INSTRUCTION)]
            : [];
    assert.deepEqual(inputOf(body), [...inputOf(baseline.body), ...tail]);
    assert.equal(requestEffort(body), requestEffort(baseline.body));
    assert.deepEqual(body.tools, protocol === "recovery" ? [] : baseline.body.tools);
  });
}
