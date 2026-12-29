import assert from "node:assert/strict";
import { zstdDecompressSync } from "node:zlib";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type Model, normalizeContext, type Provider } from "@earendil-works/pi-ai";
import { convertToLlm, estimateTokens, findCutPoint, SessionManager } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { buildReplacementHistory, createCheckpointDetails, fallbackSummary } from "../src/checkpoint.js";
import { PLAINTEXT_CHECKPOINT_TYPE } from "../src/checkpoint-portability.js";
import { asyncCheckpointCut, projectedKeptMessages } from "../src/checkpoint-projection.js";
import { createCodexCompactExtension } from "../src/codex-compact.js";
import type { JsonObject } from "../src/protocol.js";
import { DEFAULT_CODEX_COMPACT_SETTINGS } from "../src/settings.js";

const model: Model<"openai-codex-responses"> = {
  id: "fixture",
  name: "Fixture",
  api: "openai-codex-responses",
  provider: "openai-codex",
  baseUrl: "https://fixture.invalid/backend-api",
  reasoning: false,
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 100_000,
  maxTokens: 10_000,
};
const apiKey = `header.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture-account" } })).toString("base64url")}.signature`;

const route = {
  provider: model.provider,
  api: model.api,
  profile: "codex-responses-v1",
  modelId: model.id,
  protocol: "remote-v2",
} as const;

async function wire(
  session: SessionManager,
  activeModel: Model<"openai-codex-responses" | "openai-responses"> = model,
  current = session.buildSessionContext().messages,
): Promise<JsonObject[]> {
  const codex = activeModel.api === "openai-codex-responses";
  const specifier = codex ? "@earendil-works/pi-ai/providers/openai-codex" : "@earendil-works/pi-ai/providers/openai";
  const factory = codex ? "openaiCodexProvider" : "openaiProvider";
  const provider: Provider = (await import(specifier))[factory]();
  // A fresh extension with async disabled has only the persisted checkpoint.
  const mock = createMockPi();
  const { ctx } = createMockContext({ model: activeModel, sessionManager: session });
  const state = {
    kind: "loaded" as const,
    path: "fixture",
    settings: { ...DEFAULT_CODEX_COMPACT_SETTINGS, asyncCompaction: false },
  };
  createCodexCompactExtension({
    settingsRuntime: {
      get: () => state,
      reload: async () => state,
      update: async () => state,
      async flush() {},
    },
  })(mock.pi);
  const projected = (await mock.events.get("context_with_system")?.[0]?.(
    { type: "context_with_system", messages: structuredClone(current) },
    ctx,
  )) as { messages: AgentMessage[] } | undefined;
  const messages = projected?.messages ?? current;
  const requests: JsonObject[][] = [];
  const result = await provider
    .streamSimple(activeModel, normalizeContext({ messages: convertToLlm(messages) }), {
      apiKey,
      maxRetries: 0,
      transport: "sse",
      onPayload: (payload) =>
        mock.events.get("before_provider_request")?.[0]?.({ type: "before_provider_request", payload }, ctx),
      fetch: async (_url, init) => {
        const body = init?.body;
        const raw = body instanceof Uint8Array ? zstdDecompressSync(body).toString("utf8") : String(body);
        requests.push(JSON.parse(raw).input);
        return new Response(
          'data: {"type":"response.completed","response":{"id":"resp_fixture","status":"completed","output":[]}}\n\n',
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    })
    .result();
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.equal(requests.length, 1);
  return requests[0];
}

for (const activeModel of [model, { ...model, api: "openai-responses", provider: "openai" }] as const) {
  test(`${activeModel.api} ignores tool result metadata but replays signed reasoning and tool content`, async () => {
    const session = SessionManager.inMemory();
    const reasoning = { type: "reasoning", id: "rs_fixture", summary: [], encrypted_content: "signed" };
    const args = { nested: { details: "查詢" } };
    const assistant = {
      role: "assistant",
      api: activeModel.api,
      provider: activeModel.provider,
      model: activeModel.id,
      timestamp: 1,
      stopReason: "toolUse",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...model.cost, total: 0 } },
    } as const;
    const thinking = { type: "thinking", thinking: "summary" } as const;
    const call = { type: "toolCall", id: "call_1|fc_1", name: "lookup", arguments: args } as const;
    const signed = { ...assistant, content: [{ ...thinking, thinkingSignature: JSON.stringify(reasoning) }, call] };
    const output: AgentMessage = {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      timestamp: 2,
      isError: false,
      content: [
        { type: "text", text: "結果" },
        { type: "image", mimeType: "image/png", data: "AQ==" },
      ],
    };
    const input = await wire(session, activeModel, [signed, { ...output, details: { local: "metadata" } }]);
    assert.deepEqual(await wire(session, activeModel, [signed, output]), input);
    assert.deepEqual(input[0], reasoning);
    assert.equal(input[1].arguments, JSON.stringify(args));
    assert.deepEqual(input[2].output, [
      { type: "input_text", text: "結果" },
      { type: "input_image", detail: "auto", image_url: "data:image/png;base64,AQ==" },
    ]);
    const unsigned = { ...assistant, content: [thinking, call] };
    assert.deepEqual(await wire(session, activeModel, [unsigned, output]), input.slice(1));
  });
}

function append(session: SessionManager, i: number) {
  if (i === 101)
    return session.appendMessage({
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      timestamp: i,
      stopReason: "toolUse",
      content: [{ type: "toolCall", id: "call_101|fc_101", name: "lookup", arguments: { n: 101 } }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...model.cost, total: 0 } },
    });
  if (i === 102)
    return session.appendMessage({
      role: "toolResult",
      toolCallId: "call_101|fc_101",
      toolName: "lookup",
      timestamp: i,
      isError: false,
      content: [{ type: "text", text: "#102" }],
    });
  if (i === 103)
    return session.appendMessage({
      role: "user",
      content: [
        { type: "text", text: "#103" },
        { type: "image", mimeType: "image/png", data: "AA==" },
      ],
      timestamp: i,
    });
  return session.appendMessage({ role: "user", content: `#${i}`, timestamp: i });
}

for (const piCut of [90, 110]) {
  test(`snapshot #100, Pi cut #${piCut}: provider replays #101–120 once across reload and another compaction`, async () => {
    const session = SessionManager.inMemory();
    const ids: string[] = [];
    for (let i = 1; i <= 100; i++) ids[i] = append(session, i);
    const snapshot = await wire(session);
    for (let i = 101; i <= 120; i++) ids[i] = append(session, i);
    const before = await wire(session);
    assert.equal(snapshot.length, 100);
    assert.deepEqual(before.slice(0, snapshot.length), snapshot);
    const suffix = before.slice(snapshot.length);
    assert.equal(suffix.length, 20);
    assert.equal(suffix[0].type, "function_call");
    assert.equal(suffix[1].type, "function_call_output");
    assert.equal(suffix[0].call_id, "call_101");
    assert.equal(suffix[0].call_id, suffix[1].call_id);
    assert.match(JSON.stringify(suffix[2]), /input_image/);
    const branch = session.getBranch();
    const keepRecentTokens = session
      .buildSessionContext()
      .messages.slice(piCut - 1)
      .reduce((sum, message) => sum + estimateTokens(message), 0);
    const { firstKeptEntryIndex } = findCutPoint(branch, 0, branch.length, keepRecentTokens);
    assert.equal(branch[firstKeptEntryIndex].id, ids[piCut]);
    const cut = asyncCheckpointCut(branch, branch[firstKeptEntryIndex].id, ids[100]);
    assert.ok(cut);
    assert.equal(cut.firstKeptEntryId, ids[Math.min(piCut, 101)]);
    assert.equal(cut.compactedThroughEntryId, ids[100]);
    assert.equal(cut.keptMessages.length, piCut === 90 ? 11 : 0);
    const opaque = { type: "compaction", encrypted_content: "opaque-first" };
    const details = createCheckpointDetails({
      ...route,
      replacementHistory: buildReplacementHistory(snapshot, opaque),
      ...cut,
    });
    assert.equal(details.version, 4);
    session.appendCompaction(fallbackSummary(details.checkpointId), cut.firstKeptEntryId, 120, details, true);
    const replay = await wire(session);
    assert.deepEqual(replay, [...snapshot, opaque, ...suffix]);
    const projected = structuredClone(session.buildSessionContext().messages);
    const output = projected.find((message) => message.role === "toolResult");
    assert.ok(output);
    output.content = [...output.content, { type: "image", mimeType: "image/png", data: "AQ==" }];
    const withImage = await wire(session, model, projected);
    assert.deepEqual(withImage.slice(0, 102), replay.slice(0, 102));
    assert.match(JSON.stringify(withImage[102]), /input_image/);
    assert.deepEqual(withImage.slice(103), replay.slice(103));
    const stored = JSON.parse(JSON.stringify([session.getHeader(), ...session.getEntries()]));
    assert.deepEqual(await wire(SessionManager.inMemory(undefined, undefined, stored)), replay);
    stored.at(-1).details.asyncDecision = "ready";
    const resumed = SessionManager.inMemory(undefined, undefined, stored);
    const diagnosed = await wire(resumed);
    assert.deepEqual(diagnosed, replay);
    assert.doesNotMatch(JSON.stringify(diagnosed), /asyncDecision|ready/);
    const next = createCheckpointDetails({
      ...route,
      replacementHistory: buildReplacementHistory(replay, { ...opaque, encrypted_content: "opaque-second" }),
      keptMessages: projectedKeptMessages(resumed.getBranch(), resumed.getLeafId(), cut.firstKeptEntryId),
    });
    assert.equal(next.version, 3);
    resumed.appendCompaction(fallbackSummary(next.checkpointId), cut.firstKeptEntryId, 121, next, true);
    append(resumed, 121);
    assert.deepEqual(await wire(resumed), [
      ...next.replacementHistory,
      { role: "user", content: [{ type: "input_text", text: "#121" }] },
    ]);
  });
}

test("switching providers replays the saved plaintext and uncompressed suffix without exposing the v4 opaque item", async () => {
  const session = SessionManager.inMemory();
  const covered = append(session, 1);
  append(session, 2);
  const cut = asyncCheckpointCut(session.getBranch(), covered, covered);
  assert.ok(cut);
  const details = createCheckpointDetails({
    ...route,
    ...cut,
    replacementHistory: [{ type: "compaction", encrypted_content: "issuer-only" }],
  });
  const entryId = session.appendCompaction(
    fallbackSummary(details.checkpointId),
    cut.firstKeptEntryId,
    2,
    details,
    true,
  );
  session.appendCustomEntry(PLAINTEXT_CHECKPOINT_TYPE, {
    entryId,
    checkpointId: details.checkpointId,
    summary: "portable summary",
  });
  const switched = await wire(session, { ...model, provider: "another-codex-provider" });
  assert.equal(switched.length, 2);
  assert.match(JSON.stringify(switched[0]), /portable summary/);
  assert.doesNotMatch(JSON.stringify(switched), /issuer-only|PI_CODEX_REMOTE_CHECKPOINT/);
  assert.deepEqual(switched[1], { role: "user", content: [{ type: "input_text", text: "#2" }] });
  assert.deepEqual(await wire(session), [...details.replacementHistory, switched[1]]);
});
