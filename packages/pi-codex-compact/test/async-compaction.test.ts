import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import {
  type AssistantMessage,
  cleanupSessionResources,
  InMemoryCredentialStore,
  type Model,
  type Provider,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";
import {
  estimateTokens,
  ModelRegistry,
  ModelRuntime,
  type SessionBeforeCompactEvent,
  type SessionBeforeCompactResult,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, onTestFinished, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { createCheckpointDetails, fallbackSummary, parseCheckpointDetails } from "../src/checkpoint.js";
import { createCodexCompactExtension } from "../src/codex-compact.js";
import { type CodexCompactSettingsState, DEFAULT_CODEX_COMPACT_SETTINGS } from "../src/settings.js";
import { interceptCodexSockets } from "./codex-socket.js";

const specifier = "@earendil-works/pi-ai/providers/openai";
const { openaiProvider } = (await import(specifier)) as { openaiProvider(): Provider };
const model: Model<"openai-responses"> = {
  provider: "openai",
  api: "openai-responses",
  id: "fixture",
  name: "fixture",
  baseUrl: "https://fixture.invalid/v1",
  contextWindow: 272_000,
  maxTokens: 8192,
  input: ["text"],
  reasoning: false,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

function completionEvents(
  opaque?: string,
  usage: Record<string, number> = { input_tokens: 9, output_tokens: 1, total_tokens: 10 },
) {
  const item = opaque
    ? { type: "compaction", encrypted_content: opaque }
    : {
        type: "message",
        id: "msg_1",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "recovered", annotations: [] }],
      };
  return [
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        id: "resp_1",
        status: "completed",
        output: [item],
        usage,
      },
    },
  ];
}

function completed(opaque?: string, usage?: Record<string, number>) {
  const events = completionEvents(opaque, usage);
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function fixture(socket = false) {
  const mock = createMockPi();
  const manager = SessionManager.inMemory();
  const usage = { tokens: 176_800 as number | null, contextWindow: model.contextWindow };
  const compaction = {
    enabled: true,
    reserveTokens: 15_000,
    modelOverrides: {} as Record<string, { reserveTokens: number }>,
  };
  const state: CodexCompactSettingsState = {
    kind: "loaded",
    path: "unused",
    document: {},
    settings: {
      ...DEFAULT_CODEX_COMPACT_SETTINGS,
      protocol: "remote-v2",
      asyncCompaction: true,
      maxRetries: 0,
    },
  };
  const started = Promise.withResolvers<void>();
  const billed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<Response>();
  const appendUsage = vi.fn((_entry: { usage: AssistantMessage["usage"] }) => billed.resolve());
  Object.assign(mock.pi, { getSettings: () => ({ compaction }), appendUsage });
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    if (fetch.mock.calls.length === 1) {
      started.resolve();
      return release.promise;
    }
    return completed(String(init?.body).includes("compaction_trigger") ? "foreground" : undefined);
  });
  const native = openaiProvider();
  const signals: AbortSignal[] = [];
  const provider: Provider = {
    ...native,
    stream(m, context, options) {
      if (options?.signal) signals.push(options.signal);
      return native.stream(m, context, options);
    },
  };
  const getApiKeyAndHeaders = vi.fn(async () => ({ ok: true, apiKey: "first" }));
  const getSystemPrompt = vi.fn(() => "prompt");
  const getContextUsage = vi.fn(() => usage);
  const { ctx, notifications, statuses } = createMockContext({
    model,
    sessionManager: manager,
    getContextUsage,
    getSystemPrompt,
    modelRegistry: { getApiKeyAndHeaders, getProvider: () => provider },
  });
  createCodexCompactExtension({
    fetch: socket ? undefined : fetch,
    settingsRuntime: {
      get: () => structuredClone(state),
      reload: async () => state,
      update: async () => state,
      flush: async () => {},
    },
  })(mock.pi);
  const emit = (type: string, fields = {}) => mock.events.get(type)?.[0]?.({ type, ...fields }, ctx);
  const assistant: AssistantMessage = {
    role: "assistant",
    model: model.id,
    provider: model.provider,
    api: model.api,
    timestamp: 2,
    content: [{ type: "text", text: "answer" }],
    stopReason: "stop",
    usage: { input: 9, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { ...model.cost, total: 0 } },
  };
  const first = manager.appendMessage({ role: "user", content: "question", timestamp: 1 });
  const turn = (fields = {}) => {
    const messageEntryId = manager.appendMessage(assistant);
    assert.equal(
      emit("turn_end", {
        message: assistant,
        messageEntryId,
        outcome: "completed",
        entries: [],
        toolResults: [],
        toolResultEntryIds: [],
        ...fields,
      }),
      undefined,
    );
    return messageEntryId;
  };
  const compact = async (
    fields: Partial<SessionBeforeCompactEvent> = {},
    firstKeptEntryId = manager.getLeafId() ?? first,
  ) => {
    const event: SessionBeforeCompactEvent = {
      type: "session_before_compact",
      reason: "threshold",
      willRetry: false,
      branchEntries: manager.getBranch(),
      signal: new AbortController().signal,
      preparation: {
        firstKeptEntryId,
        messagesToSummarize: [],
        turnPrefixMessages: [],
        isSplitTurn: false,
        tokensBefore: 258_000,
        fileOps: { read: new Set(), written: new Set(), edited: new Set() },
        settings: { enabled: true, reserveTokens: compaction.reserveTokens, keepRecentTokens: 100 },
      },
      ...fields,
    };
    return (await emit(event.type, event)) as SessionBeforeCompactResult | undefined;
  };
  const ready = async () => {
    turn();
    await started.promise;
    release.resolve(completed("background"));
    await billed.promise;
    await setImmediate();
  };
  return {
    manager,
    turn,
    first,
    assistant,
    emit,
    compact,
    ready,
    compaction,
    settings: state.settings,
    usage,
    getContextUsage,
    getApiKeyAndHeaders,
    getSystemPrompt,
    appendUsage,
    signals,
    fetch,
    notifications,
    statuses,
    started: started.promise,
    billed: billed.promise,
    release: release.resolve,
    reject: release.reject,
    pi: mock.rawPi,
    provider,
    ctx,
  };
}

type Fixture = ReturnType<typeof fixture>;

function decision(result: SessionBeforeCompactResult | undefined) {
  return (result?.compaction?.details as { asyncDecision?: string } | undefined)?.asyncDecision;
}

async function useRegistry(f: Fixture, adapter: "builtin" | "native" | "custom") {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  onTestFinished(() => runtime.dispose());
  const registry = new ModelRegistry(runtime);
  const builtin = registry.getProvider(f.assistant.provider);
  assert.ok(builtin);
  if (adapter === "native") registry.registerProvider({ ...builtin });
  if (adapter === "custom")
    registry.registerProvider(f.assistant.provider, {
      api: f.assistant.api,
      streamSimple: (m, context, options) => builtin.streamSimple(m, context, options),
    });
  assert.equal(registry.getRegisteredProviderIds().includes(f.assistant.provider), adapter !== "builtin");
  Object.assign(registry, { getApiKeyAndHeaders: f.getApiKeyAndHeaders });
  Object.assign(f.ctx, { modelRegistry: registry });
  return registry;
}

function sizedSuffix(
  f: Fixture,
  bytes: number,
  metadataBytes: number,
  pairing: "valid" | "aborted" | "orphan" = "valid",
  image = false,
) {
  const history = [
    { role: "user", content: [{ type: "input_text", text: "question" }] },
    { type: "compaction", encrypted_content: "background" },
  ];
  const call: AssistantMessage = {
    ...f.assistant,
    stopReason: pairing === "aborted" ? "aborted" : "toolUse",
    content: [
      {
        type: "thinking",
        thinking: "分析",
        thinkingSignature: JSON.stringify({ type: "reasoning", encrypted_content: "s".repeat(300_000) }),
      },
      { type: "toolCall", id: "read", name: "read", arguments: { details: "保留" } },
    ],
  };
  const result: ToolResultMessage = {
    role: "toolResult",
    toolCallId: "read",
    toolName: "read",
    isError: false,
    timestamp: 4,
    content: [{ type: "text", text: "資料" }],
  };
  const block = { type: "image" as const, mimeType: "image/png", data: "" };
  if (image) result.content.push(block);
  const size = () =>
    Buffer.byteLength(JSON.stringify([history, "prompt", [], pairing === "orphan" ? [result] : [call, result]]));
  const part = result.content[0];
  assert.ok(part.type === "text");
  part.text += "x".repeat(bytes - size());
  assert.equal(size(), bytes);
  result.details = "y".repeat(metadataBytes - Buffer.byteLength(',"details":""'));
  assert.equal(size(), bytes + metadataBytes);
  if (image) block.data = "A".repeat(1_225_680);
  const id = pairing === "orphan" ? undefined : f.manager.appendMessage(call);
  f.manager.appendMessage(Object.freeze(result));
  return { id, history };
}

for (const [bytes, metadata, adapter, pairing, expected] of [
  [830_793, 226_484, "builtin", "valid", "ready"],
  [1_201_057, 179_578, "builtin", "valid", "foreground_budget"],
  [956_924, 128, "builtin", "valid", "ready"],
  [956_925, 128, "builtin", "valid", "foreground_budget"],
  [830_793, 226_484, "native", "valid", "foreground_budget"],
  [830_793, 226_484, "custom", "valid", "foreground_budget"],
  [830_793, 226_484, "unknown", "valid", "foreground_budget"],
  [830_793, 226_484, "unavailable", "valid", "foreground_budget"],
  [830_793, 226_484, "builtin", "aborted", "foreground_pairing"],
  [830_793, 226_484, "builtin", "orphan", "foreground_pairing"],
] as const) {
  test(`threshold budget: ${adapter}, ${bytes} bytes plus ${metadata} metadata, ${pairing}`, async () => {
    const f = fixture();
    if (adapter === "unavailable") {
      const registry = await useRegistry(f, "builtin");
      registry.getRegisteredProviderIds = () => {
        throw new Error("registry unavailable");
      };
    } else if (adapter !== "unknown") await useRegistry(f, adapter);
    f.compaction.reserveTokens = 32_768;
    await f.ready();
    const through = f.manager.getLeafId();
    const { id, history } = sizedSuffix(f, bytes, metadata, pairing);
    const branch = structuredClone(f.manager.getBranch());
    const result = await f.compact();
    assert.equal(f.fetch.mock.calls.length, expected === "ready" ? 1 : 2);
    assert.equal(f.appendUsage.mock.calls.length, 1);
    assert.equal(result?.compaction?.usage?.totalTokens, expected === "ready" ? undefined : 10);
    assert.deepEqual(f.manager.getBranch(), branch);
    if (expected === "ready") {
      const details = parseCheckpointDetails(result?.compaction?.details);
      assert.deepEqual(details?.replacementHistory, history);
      assert.equal(details?.compactedThroughEntryId, through);
      assert.equal(result?.compaction?.firstKeptEntryId, id);
      assert.deepEqual(details?.keptMessageFingerprints, []);
    }
    assert.equal(decision(result), expected);
  });
}

test("a fitting suffix cannot rescue an invalid Pi cut", async () => {
  const f = fixture();
  await useRegistry(f, "builtin");
  f.compaction.reserveTokens = 32_768;
  await f.ready();
  sizedSuffix(f, 830_793, 226_484);
  const result = await f.compact({}, "missing");
  assert.equal(result?.compaction, undefined);
  assert.equal(f.fetch.mock.calls.length, 2);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("default settings register no turn boundary handler", () => {
  const mock = createMockPi();
  createCodexCompactExtension()(mock.pi);
  assert.equal(mock.events.has("turn_end"), false);
});

test("disabled async does not inspect the branch or usage; the master switch also gates speculation", async () => {
  const f = fixture();
  const branch = vi.spyOn(f.manager, "getBranch");
  f.settings.asyncCompaction = false;
  f.turn();
  f.settings.asyncCompaction = true;
  f.settings.enabled = false;
  f.turn();
  await setImmediate();
  assert.equal(branch.mock.calls.length, 0);
  assert.equal(f.getContextUsage.mock.calls.length, 0);
  assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 0);
  assert.equal(f.fetch.mock.calls.length, 0);
});

test("requires a completed, persisted turn, V2, known usage and room before Pi's own threshold", async () => {
  const f = fixture();
  f.turn({ outcome: "aborted" });
  f.turn({ messageEntryId: "missing" });
  f.turn({ entries: [{ type: "custom_message" }] });
  for (const protocol of ["auto", "responses-compact", "context-management"] as const) {
    f.settings.protocol = protocol;
    f.turn();
  }
  f.settings.protocol = "remote-v2";
  f.compaction.enabled = false;
  f.turn();
  f.compaction.enabled = true;
  for (const tokens of [null, NaN, 176_799, 257_001]) {
    f.usage.tokens = tokens;
    f.turn();
  }
  f.usage.tokens = 176_800;
  f.compaction.modelOverrides["openai/fixture"] = { reserveTokens: 96_000 };
  f.turn();
  f.compaction.modelOverrides["openai/fixture"] = { reserveTokens: 15_000 };
  f.settings.modelAsyncCompactThresholdPercent = 70;
  f.turn();
  await setImmediate();
  assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 0);
  f.usage.tokens = 190_400;
  await f.ready();
  assert.equal(f.fetch.mock.calls.length, 1);
});

test("root only checks pi-subagents depth, not Pi's fork parent", async () => {
  const f = fixture();
  f.settings.asyncCompactionRootOnly = true;
  vi.stubEnv("PI_SUBAGENT_DEPTH", "1");
  f.turn();
  await setImmediate();
  assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 0);
  const child = fixture();
  await child.ready();
  vi.stubEnv("PI_SUBAGENT_DEPTH", undefined);
  f.manager.newSession({ parentSession: "parent.jsonl" });
  assert.equal(f.manager.getHeader()?.parentSession, "parent.jsonl");
  await f.ready();
  assert.equal(f.fetch.mock.calls.length, 1);
});

for (const reason of ["manual", "overflow", "custom"] as const) {
  test(`${reason} uses the foreground path and consumes no prepared result`, async () => {
    const f = fixture();
    await f.ready();
    const result = await f.compact(
      reason === "custom" ? { customInstructions: "Focus" } : { reason, willRetry: reason === "overflow" },
    );
    const details = parseCheckpointDetails(result?.compaction?.details);
    assert.equal(details?.replacementHistory.at(-1)?.encrypted_content, "foreground");
    assert.equal(decision(result), undefined);
    assert.equal(f.fetch.mock.calls.length, 2);
    assert.equal(f.appendUsage.mock.calls.length, 1);
  });
}

for (const change of ["auth", "prompt", "tools", "settings", "history", "budget", "unpaired", "branch"] as const) {
  test(`discard a billed checkpoint after a change to ${change}`, async () => {
    const f = fixture();
    await f.ready();
    if (change === "auth") f.getApiKeyAndHeaders.mockResolvedValue({ ok: true, apiKey: "other" });
    if (change === "prompt") f.getSystemPrompt.mockReturnValue("new prompt");
    if (change === "tools") f.pi.setActiveTools(["new-tool"]);
    if (change === "settings") f.settings.asyncCompaction = false;
    if (change === "history") {
      const first = f.manager.getEntry(f.first);
      assert.ok(first?.type === "message" && first.message.role === "user");
      first.message.content = "edited";
    }
    if (change === "budget") f.manager.appendMessage({ role: "user", content: "x".repeat(1_030_000), timestamp: 3 });
    if (change === "unpaired")
      f.manager.appendMessage({
        ...f.assistant,
        content: [{ type: "toolCall", id: "tool", name: "read", arguments: {} }],
      });
    if (change === "branch") f.manager.branch(f.first);
    const result = await f.compact();
    const reason =
      change === "settings"
        ? undefined
        : change === "budget"
          ? "foreground_budget"
          : change === "unpaired"
            ? "foreground_pairing"
            : "foreground_invalid";
    assert.equal(decision(result), reason);
    assert.equal(
      parseCheckpointDetails(result?.compaction?.details)?.replacementHistory.at(-1)?.encrypted_content,
      "foreground",
    );
    assert.equal(f.appendUsage.mock.calls.length, 1);
    assert.equal(f.fetch.mock.calls.length, 2);
  });
}

test("unverifiable credentials or unexpected endpoint cannot send a background request", async () => {
  const f = fixture();
  f.getApiKeyAndHeaders.mockResolvedValue({ ok: true, apiKey: "" });
  f.turn();
  await setImmediate();
  assert.equal(f.signals.length, 0);
  const other = fixture();
  const native = openaiProvider();
  const stream = vi
    .spyOn(other.provider, "stream")
    .mockImplementation((m, context, options) =>
      native.stream({ ...m, baseUrl: "https://elsewhere.invalid/v1" }, context, options),
    );
  other.turn();
  await setImmediate();
  assert.equal(stream.mock.calls.length, 1);
  assert.equal(other.fetch.mock.calls.length, 0);
  assert.equal(other.appendUsage.mock.calls.length, 0);
});

function codexAuth(f: Fixture, baseUrl?: string) {
  const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
  f.getApiKeyAndHeaders.mockResolvedValue({
    ok: true,
    apiKey: `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`,
    ...(baseUrl && { baseUrl }),
  });
  f.compaction.reserveTokens = 32_768;
}

test("the built-in Codex registry also discounts only tool result metadata", async () => {
  const f = fixture();
  selectCodex(f);
  await useRegistry(f, "builtin");
  codexAuth(f);
  await f.ready();
  sizedSuffix(f, 830_793, 226_484);
  assert.equal(decision(await f.compact()), "ready");
  assert.equal(f.fetch.mock.calls.length, 1);
});

for (const delta of [0, 1, 5]) {
  test(`Codex adoption charges tool images like Pi, ${delta} bytes past the last fitting byte`, async () => {
    const f = fixture();
    selectCodex(f);
    await useRegistry(f, "builtin");
    codexAuth(f);
    await f.ready();
    f.fetch.mockResolvedValueOnce(completed("foreground"));
    const imageTokens = estimateTokens({
      role: "toolResult",
      toolCallId: "read",
      toolName: "read",
      isError: false,
      timestamp: 4,
      content: [{ type: "image", data: "AQ==", mimeType: "image/png" }],
    });
    sizedSuffix(f, 956_924 - 4 * imageTokens + delta, 128, "valid", true);
    const original = structuredClone(f.manager.getBranch());
    assert.equal(decision(await f.compact()), delta === 0 ? "ready" : "foreground_budget");
    assert.deepEqual(f.manager.getBranch(), original);
    assert.equal(f.fetch.mock.calls.length, delta === 0 ? 1 : 2);
  });
}

for (const kind of ["user", "invalid data", "unknown MIME", "text-only model", "native override"] as const) {
  test(`Codex retains the full byte estimate for ${kind}`, async () => {
    const f = fixture();
    const codex = selectCodex(f);
    if (kind === "text-only model") codex.input = ["text"];
    await useRegistry(f, kind === "native override" ? "native" : "builtin");
    codexAuth(f);
    await f.ready();
    f.fetch.mockResolvedValueOnce(completed("foreground"));
    const image = {
      type: "image" as const,
      mimeType: kind === "unknown MIME" ? "image/example" : "image/png",
      data: (kind === "invalid data" ? "!" : "A").repeat(1_225_680),
    };
    if (kind === "user") f.manager.appendMessage({ role: "user", timestamp: 3, content: [image] });
    else {
      f.manager.appendMessage({
        ...f.assistant,
        content: [{ type: "toolCall", id: "read", name: "read", arguments: {} }],
      });
      f.manager.appendMessage({
        role: "toolResult",
        toolCallId: "read",
        toolName: "read",
        isError: false,
        timestamp: 4,
        content: [image],
      });
    }
    assert.equal(decision(await f.compact()), "foreground_budget");
  });
}

function selectCodex(f: Fixture) {
  const codex = {
    ...model,
    input: ["text", "image"],
    provider: "openai-codex",
    api: "openai-codex-responses",
    baseUrl: "https://chatgpt.com/backend-api",
  };
  Object.assign(f.ctx, { model: codex });
  Object.assign(f.assistant, { provider: codex.provider, api: codex.api });
  return codex;
}

async function imageFixture(kind: "tool" | "user" | "none", mode = "enabled", modelId = model.id, socket = false) {
  const f = fixture(socket);
  const codex = selectCodex(f);
  const image = { type: "image", data: "AQ==", mimeType: "image/png" } as const;
  if (kind === "tool") {
    f.manager.appendMessage({
      ...f.assistant,
      content: [{ type: "toolCall", id: "read", name: "read", arguments: {} }],
    });
    f.manager.appendMessage({
      role: "toolResult",
      toolCallId: "read",
      toolName: "read",
      isError: false,
      timestamp: 3,
      content: [image],
    });
  }
  if (kind === "user") f.manager.appendMessage({ role: "user", timestamp: 3, content: [image] });
  await f.emit("provider_stream_event", {
    provider: codex.provider,
    api: codex.api,
    model: modelId,
    data: { type: "response.completed", response: { image: { context_compression: mode } } },
  });
  return f;
}

for (const adapter of ["native", "custom", "unknown", "unavailable", "no socket"] as const) {
  test(`compressed tool images with ${adapter} skip background dispatch`, async () => {
    const wire = interceptCodexSockets();
    const f = await imageFixture("tool", "enabled", model.id, true);
    if (adapter !== "unknown") {
      const registry = await useRegistry(f, adapter === "native" || adapter === "custom" ? adapter : "builtin");
      if (adapter === "unavailable")
        registry.getRegisteredProviderIds = () => {
          throw new Error("registry unavailable");
        };
      if (adapter === "no socket") vi.stubGlobal("WebSocket", undefined);
    }
    f.turn();
    await setImmediate();
    assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 0);
    assert.equal(wire.requests.length, 0);
    assert.equal(wire.http.mock.calls.length, 0);
  });
}

test("background image auth cannot redirect the Codex socket", async () => {
  const wire = interceptCodexSockets();
  const f = await imageFixture("tool", "enabled", model.id, true);
  await useRegistry(f, "builtin");
  codexAuth(f, "https://other.invalid");
  f.turn();
  await setImmediate();
  assert.equal(wire.requests.length, 0);
  assert.equal(wire.http.mock.calls.length, 0);
});

async function pendingImage() {
  const wire = interceptCodexSockets(({ socket }) => {
    if (wire.requests.length > 1) socket.reply(...completionEvents("foreground"));
  });
  const f = await imageFixture("tool", "enabled", model.id, true);
  await useRegistry(f, "builtin");
  codexAuth(f);
  onTestFinished(() => cleanupSessionResources(f.manager.getSessionId()));
  f.turn();
  const { socket } = await wire.first;
  return { f, wire, socket };
}

test("the ready image socket offers v3 once without a suffix", async () => {
  const { f, wire, socket } = await pendingImage();
  socket.reply(...completionEvents("background"));
  await f.billed;
  await setImmediate();
  const result = await f.compact();
  assert.equal(decision(result), "ready");
  assert.equal(parseCheckpointDetails(result?.compaction?.details)?.version, 3);
  assert.equal(socket.readyState, 3);
  await f.emit("session_compact_failed");
  f.turn();
  await setImmediate();
  assert.equal(wire.requests.length, 1);
  assert.equal(f.appendUsage.mock.calls.length, 1);
});

for (const event of ["session_tree", "session_shutdown", "session_start", "model_select"] as const) {
  test(`${event} closes the pending image socket, ignoring a late reply`, async () => {
    const { f, wire, socket } = await pendingImage();
    await f.emit(event, { model });
    await setImmediate();
    assert.equal(socket.readyState, 3);
    socket.reply(...completionEvents("late"));
    await setImmediate();
    assert.equal(f.appendUsage.mock.calls.length, 0);
    assert.equal(wire.requests.length, 1);
    assert.equal(wire.http.mock.calls.length, 0);
  });
}

for (const change of ["account", "settings", "history"] as const) {
  test(`a change of ${change} at threshold cancels the pending image socket`, async () => {
    const { f, wire, socket } = await pendingImage();
    if (change === "settings") f.settings.modelAsyncCompactThresholdPercent = 80;
    if (change === "account") f.getApiKeyAndHeaders.mockResolvedValueOnce({ ok: true, apiKey: "other" });
    if (change === "history") f.manager.appendContextEdit(f.first, { content: "changed" });
    assert.equal(decision(await f.compact()), "foreground_invalid");
    assert.equal(socket.readyState, 3);
    assert.equal(wire.requests.length, 2);
    assert.equal(wire.requests[1].socket.headers.get("session-id"), f.manager.getSessionId());
    assert.equal(wire.http.mock.calls.length, 0);
  });
}

for (const failure of ["transport", "timeout", "invalid", "incomplete", "partial"] as const) {
  test(`image socket ${failure}: no HTTP retry and one foreground fallback at threshold`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { f, wire, socket } = await pendingImage();
    if (failure === "transport") socket.dispatchEvent(new Event("error"));
    if (failure === "timeout") await vi.advanceTimersByTimeAsync(f.settings.requestTimeoutMs);
    if (failure === "invalid") socket.reply(...completionEvents());
    if (failure === "incomplete" || failure === "partial") {
      const [item, end] = completionEvents("incomplete");
      socket.reply(item, {
        ...end,
        type: failure === "partial" ? "response.done" : "response.incomplete",
        response: { ...end.response, status: "incomplete" },
      });
    }
    await setImmediate();
    assert.equal(socket.readyState, 3);
    f.turn();
    await setImmediate();
    assert.equal(wire.requests.length, 1);
    assert.equal(decision(await f.compact()), "foreground_failed");
    assert.equal(wire.requests.length, 2);
    assert.equal(wire.http.mock.calls.length, 0);
    assert.equal(f.appendUsage.mock.calls.length, failure === "timeout" || failure === "transport" ? 0 : 1);
  });
}

for (const event of [
  { type: "error", code: "websocket_connection_limit_reached" },
  { type: "error", error: { code: "previous_response_not_found" } },
  { type: "response.failed", response: { error: { code: "websocket_connection_limit_reached" } } },
]) {
  test(`an isolated socket does not resend the snapshot on ${JSON.stringify(event)}`, async () => {
    const { f, wire, socket } = await pendingImage();
    socket.reply(event);
    await setImmediate();
    assert.equal(socket.readyState, 3);
    assert.equal(wire.requests.length, 1);
    assert.equal(decision(await f.compact()), "foreground_failed");
    assert.equal(wire.requests.length, 2);
    assert.equal(wire.requests[1].socket.headers.get("session-id"), f.manager.getSessionId());
    assert.equal(wire.http.mock.calls.length, 0);
  });
}

test("a rejected background image request pauses the foreground route too", async () => {
  const { f, wire, socket } = await pendingImage();
  socket.reply({
    type: "error",
    error: { code: "hardened_oauth_rule_missing", type: "rejected_by_hardened_oauth_boundary" },
  });
  await setImmediate();
  assert.equal(socket.readyState, 3);
  assert.equal(await f.compact(), undefined);
  assert.equal(wire.requests.length, 1);
  assert.equal(wire.http.mock.calls.length, 0);
});

test("unverified compressed Codex tool images skip background projection retries, auth, timers and SSE", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f = await imageFixture("tool");
  const clone = vi.spyOn(globalThis, "structuredClone");
  try {
    for (let i = 0; i < 20; i++) f.turn();
    await setImmediate();
    assert.equal(clone.mock.calls.filter(([arg]) => Array.isArray(arg) && arg[0]?.type === "message").length, 1);
  } finally {
    clone.mockRestore();
  }
  assert.equal(vi.getTimerCount(), 0);
  assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 0);
  assert.equal(f.signals.length, 0);
  assert.equal(f.fetch.mock.calls.length, 0);
  await f.emit("session_tree");
  f.turn();
  await setImmediate();
  assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 1);
});

test("a context edit can remove the tool image that blocked background preparation", async () => {
  const f = await imageFixture("tool");
  const result = f.manager.getLeafId();
  assert.ok(result);
  f.turn();
  await setImmediate();
  assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 0);
  f.manager.appendContextEdit(result, { content: "text instead" });
  f.turn();
  await setImmediate();
  assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 1);
});

for (const [kind, mode, id] of [
  ["none", "enabled", model.id],
  ["user", "enabled", model.id],
  ["tool", "disabled", model.id],
  ["tool", "enabled", "different"],
] as const) {
  test(`${kind} image, compression ${mode} for ${id}: background auth is still eligible`, async () => {
    const f = await imageFixture(kind, mode, id);
    f.turn();
    await setImmediate();
    assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 1);
    assert.equal(f.signals.length, 1);
  });
}

test("reported component usage counts even when the provider omits total_tokens", async () => {
  const f = fixture();
  f.turn();
  await f.started;
  f.release(completed("background", { input_tokens: 7, output_tokens: 3 }));
  await f.billed;
  const result = await f.compact();
  assert.ok(result?.compaction);
  assert.equal(result.compaction.usage, undefined);
  assert.equal(f.appendUsage.mock.calls.length, 1);
  const { usage } = f.appendUsage.mock.calls[0][0];
  assert.deepEqual([usage.input, usage.output, usage.totalTokens], [7, 3, 0]);
});

test("an account change before threshold does not wait for a stale request", async () => {
  const f = fixture();
  f.turn();
  await f.started;
  f.getApiKeyAndHeaders.mockResolvedValue({ ok: true, apiKey: "second" });
  const result = await f.compact();
  assert.equal(f.signals[0].aborted, true);
  assert.equal(result?.compaction?.usage?.totalTokens, 10);
  f.release(completed("stale"));
});

test("revalidate the account after waiting for the shared request", async () => {
  const f = fixture();
  f.turn();
  await f.started;
  const result = f.compact();
  await setImmediate();
  f.getApiKeyAndHeaders.mockResolvedValue({ ok: true, apiKey: "second" });
  f.release(completed("stale"));
  assert.equal((await result)?.compaction?.usage?.totalTokens, 10);
  assert.equal(f.appendUsage.mock.calls.length, 1);
  assert.equal(f.fetch.mock.calls.length, 2);
});

for (const late of ["success", "failure"] as const) {
  test(`tree re-arms once; a stale ${late} and its deadline cannot affect the new job`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = fixture();
    f.turn();
    await f.started;
    await vi.advanceTimersByTimeAsync(f.settings.requestTimeoutMs - 10);
    await f.emit("session_tree");
    await f.emit("session_tree");
    f.turn({ outcome: "aborted" });
    await setImmediate();
    assert.equal(f.signals[0].aborted, true);
    assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 1);

    const next = Promise.withResolvers<Response>();
    f.fetch.mockReturnValueOnce(next.promise);
    f.turn();
    f.turn();
    await setImmediate();
    assert.equal(f.fetch.mock.calls.length, 2);
    if (late === "success") f.release(completed("stale"));
    else f.reject(new Error("late failure"));
    await vi.advanceTimersByTimeAsync(10);
    assert.equal(f.signals[1].aborted, false);
    assert.equal(f.appendUsage.mock.calls.length, 0);
    next.resolve(completed("fresh"));
    await f.billed;
    await setImmediate();
    const result = await f.compact();
    assert.equal(decision(result), "ready");
    assert.equal(
      parseCheckpointDetails(result?.compaction?.details)?.replacementHistory.at(-1)?.encrypted_content,
      "fresh",
    );
    assert.equal(f.appendUsage.mock.calls.length, 1);
    assert.equal(f.fetch.mock.calls.length, 2);
    assert.equal(vi.getTimerCount(), 0);
  });
}

for (const count of [1, 2]) {
  test(`the threshold retains the cancellation reason across ${count} tree event(s) without re-dispatch`, async () => {
    const f = fixture();
    await f.ready();
    for (let i = 0; i < count; i++) await f.emit("session_tree");
    f.usage.tokens = 258_000;
    f.turn();
    await setImmediate();
    assert.equal(f.fetch.mock.calls.length, 1);
    const result = await f.compact();
    assert.equal(decision(result), "foreground_tree");
    assert.equal(result?.compaction?.usage?.totalTokens, 10);
    assert.equal(f.fetch.mock.calls.length, 2);
  });
}

test("tree aborts an in-flight claim without re-arming it", async () => {
  const f = fixture();
  f.turn();
  await f.started;
  const result = f.compact();
  await setImmediate();
  await f.emit("session_tree");
  assert.deepEqual(await result, { cancel: true });
  f.release(completed("stale"));
  f.turn();
  await setImmediate();
  assert.equal(f.fetch.mock.calls.length, 1);
  assert.equal(f.appendUsage.mock.calls.length, 0);
});

test("an empty tree notification cannot revive a failed attempt; removing its anchor allows a fresh attempt", async () => {
  const f = fixture();
  f.turn();
  await f.started;
  f.release(completed());
  await f.billed;
  await setImmediate();
  await f.emit("session_tree");
  f.turn();
  await setImmediate();
  assert.equal(f.fetch.mock.calls.length, 1);
  f.manager.branch(f.first);
  await f.emit("session_tree");
  f.fetch.mockResolvedValueOnce(completed("fresh"));
  f.turn();
  await setImmediate();
  assert.equal(f.fetch.mock.calls.length, 2);
  assert.equal(decision(await f.compact()), "ready");
  assert.equal(f.appendUsage.mock.calls.length, 2);
});

test("a timed-out job is spent even after tree navigation", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f = fixture();
  f.turn();
  await f.started;
  await vi.advanceTimersByTimeAsync(f.settings.requestTimeoutMs);
  assert.equal(f.signals[0].aborted, true);
  await f.emit("session_tree");
  f.turn();
  await setImmediate();
  assert.equal(f.fetch.mock.calls.length, 1);
  f.release(completed("late"));
});

test("a failed background request cannot explain a different session's foreground request", async () => {
  const f = fixture();
  f.turn();
  await f.started;
  f.release(completed());
  await f.billed;
  await setImmediate();
  f.manager.newSession();
  f.manager.appendMessage({ role: "user", content: "new", timestamp: 3 });
  assert.equal(decision(await f.compact()), "foreground_no_job");
});

test("switching sessions cannot bill the next session for an old completion", async () => {
  const f = fixture();
  f.turn();
  await f.started;
  const previous = f.manager.getSessionId();
  f.manager.newSession();
  assert.notEqual(f.manager.getSessionId(), previous);
  f.release(completed("late"));
  await setImmediate();
  assert.equal(f.appendUsage.mock.calls.length, 0);
  f.turn();
  await setImmediate();
  assert.equal(f.fetch.mock.calls.length, 2);
});

test("ready without a visible suffix uses v3 exactly once, even after a later veto", async () => {
  const f = fixture();
  await f.ready();
  await f.emit("agent_settled");
  const first = await f.compact();
  assert.equal(parseCheckpointDetails(first?.compaction?.details)?.version, 3);
  assert.equal(first?.compaction?.usage, undefined);
  assert.equal(f.fetch.mock.calls.length, 1);
  assert.equal(decision(first), "ready");
  await f.emit("session_compact_failed");
  await f.emit("session_tree");
  f.turn();
  await setImmediate();
  assert.equal(f.fetch.mock.calls.length, 1);
  const second = await f.compact();
  assert.equal(decision(second), "foreground_no_job");
  assert.equal(second?.compaction?.usage?.totalTokens, 10);
  assert.equal(f.fetch.mock.calls.length, 2);
});

test("one pending request per generation; a failed job does not retry on append", async () => {
  const f = fixture();
  f.turn();
  await f.started;
  f.turn();
  f.release(completed());
  await f.billed;
  await setImmediate();
  f.turn();
  await setImmediate();
  assert.equal(f.fetch.mock.calls.length, 1);
  assert.equal(f.appendUsage.mock.calls.length, 1);
  const failed = await f.compact();
  assert.equal(decision(failed), "foreground_failed");
  assert.equal(failed?.compaction?.usage?.totalTokens, 10);
  assert.equal(f.fetch.mock.calls.length, 2);
});

for (const event of [
  "session_tree",
  "session_shutdown",
  "session_start",
  "model_select",
  "session_compact",
  "session_compact_failed",
] as const) {
  test(`${event} aborts in-flight work and rejects late responses`, async () => {
    const f = fixture();
    f.turn();
    await f.started;
    await f.emit(event, { model });
    assert.equal(f.signals[0].aborted, true);
    f.release(completed("stale"));
    await setImmediate();
    assert.equal(f.appendUsage.mock.calls.length, 0);
    assert.equal(f.notifications.length, 0);
    if (event !== "session_shutdown") assert.equal((await f.compact())?.compaction?.usage?.totalTokens, 10);
  });
}

test("threshold cancellation stops a pending claim without triggering fallback", async () => {
  const f = fixture();
  f.turn();
  await f.started;
  const controller = new AbortController();
  const result = f.compact({ signal: controller.signal });
  controller.abort();
  assert.deepEqual(await result, { cancel: true });
  assert.equal(f.signals[0].aborted, true);
  assert.equal(f.fetch.mock.calls.length, 1);
  f.release(completed("late"));
});

test("a pending claim uses only the time left on the original deadline", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f = fixture();
  f.turn();
  await f.started;
  await vi.advanceTimersByTimeAsync(f.settings.requestTimeoutMs - 1);
  const result = f.compact();
  assert.equal(f.signals[0].aborted, false);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(f.signals[0].aborted, true);
  assert.equal((await result)?.compaction?.usage?.totalTokens, 10);
  assert.equal(f.fetch.mock.calls.length, 2);
  f.release(completed("stale"));
});

test("the original deadline also bounds a stalled final identity check", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f = fixture();
  f.turn();
  await f.started;
  const checking = Promise.withResolvers<void>();
  const stalled = Promise.withResolvers<{ ok: boolean; apiKey: string }>();
  f.getApiKeyAndHeaders.mockResolvedValueOnce({ ok: true, apiKey: "first" }).mockImplementationOnce(() => {
    checking.resolve();
    return stalled.promise;
  });
  const result = f.compact();
  await setImmediate();
  f.release(completed("background"));
  await checking.promise;
  await vi.advanceTimersByTimeAsync(f.settings.requestTimeoutMs);
  assert.equal((await result)?.compaction?.usage?.totalTokens, 10);
  assert.equal(f.fetch.mock.calls.length, 2);
  assert.equal(f.appendUsage.mock.calls.length, 1);
  stalled.resolve({ ok: true, apiKey: "first" });
});

test("a ready job gets a bounded identity check even long after preparation finished", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f = fixture();
  await f.ready();
  await vi.advanceTimersByTimeAsync(2 * f.settings.requestTimeoutMs);
  const stalled = Promise.withResolvers<{ ok: boolean; apiKey: string }>();
  f.getApiKeyAndHeaders.mockReturnValueOnce(stalled.promise);
  const result = f.compact();
  await vi.advanceTimersByTimeAsync(f.settings.requestTimeoutMs - 1);
  assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 2);
  assert.equal(f.fetch.mock.calls.length, 1);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(f.fetch.mock.calls.length, 2);
  assert.equal((await result)?.compaction?.usage?.totalTokens, 10);
  stalled.resolve({ ok: true, apiKey: "first" });
  await setImmediate();
  assert.equal(f.fetch.mock.calls.length, 2);
  assert.equal(f.statuses.get("codex-compact"), undefined);
});

for (const stop of ["cancel", "deadline"] as const) {
  test(`a pending claim times out into blocked foreground auth: ${stop} releases the hook`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = fixture();
    f.turn();
    await f.started;
    const controller = new AbortController();
    const result = f.compact({ signal: controller.signal });
    await setImmediate();
    const stalled = Promise.withResolvers<{ ok: boolean; apiKey: string }>();
    f.getApiKeyAndHeaders.mockReturnValue(stalled.promise);
    f.release(completed("background"));
    await f.billed;
    await setImmediate();
    assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 3);
    await vi.advanceTimersByTimeAsync(f.settings.requestTimeoutMs);
    assert.equal(f.getApiKeyAndHeaders.mock.calls.length, 4);
    assert.ok(f.statuses.get("codex-compact"));
    if (stop === "cancel") controller.abort();
    else await vi.advanceTimersByTimeAsync(f.settings.requestTimeoutMs);
    assert.deepEqual(await Promise.race([result, setImmediate("still waiting")]), { cancel: true });
    assert.equal(f.statuses.get("codex-compact"), undefined);
    assert.equal(vi.getTimerCount(), 0);
    stalled.resolve({ ok: true, apiKey: "first" });
    await setImmediate();
    assert.equal(f.fetch.mock.calls.length, 1);
  });
}

test("foreground auth and an unresponsive provider share one deadline", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f = fixture();
  const auth = Promise.withResolvers<{ ok: boolean; apiKey: string }>();
  f.getApiKeyAndHeaders.mockReturnValueOnce(auth.promise);
  const result = f.compact({ reason: "manual" });
  await vi.advanceTimersByTimeAsync(f.settings.requestTimeoutMs - 1);
  auth.resolve({ ok: true, apiKey: "first" });
  await f.started;
  assert.equal(f.signals[0].aborted, false);
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(await Promise.race([result, setImmediate("still waiting")]), { cancel: true });
  assert.equal(f.signals[0].aborted, true);
  assert.equal(f.statuses.get("codex-compact"), undefined);
  f.release(completed("late"));
  await setImmediate();
  assert.equal(f.fetch.mock.calls.length, 1);
});

for (const policy of ["cancel", "summarize"] as const) {
  test(`a background OAuth rejection pauses the route and preserves ${policy} recovery`, async () => {
    const f = fixture();
    f.settings.checkpointRecovery = policy;
    const details = createCheckpointDetails({
      provider: model.provider,
      modelId: model.id,
      api: model.api,
      profile: "openai-responses-v1",
      protocol: "remote-v2",
      replacementHistory: [{ type: "compaction", encrypted_content: "previous" }],
      keptMessages: f.manager.buildSessionContext().messages,
    });
    f.manager.appendCompaction(fallbackSummary(details.checkpointId), f.first, 200_000, details, true);
    f.turn();
    await f.started;
    f.release(
      Response.json(
        { error: { code: "hardened_oauth_rule_missing", type: "rejected_by_hardened_oauth_boundary" } },
        { status: 403 },
      ),
    );
    await setImmediate();
    assert.equal(f.notifications.length, 0);
    const result = await f.compact();
    if (policy === "cancel") assert.deepEqual(result, { cancel: true });
    else assert.match(result?.compaction?.summary ?? "", /recovered/);
    assert.equal(f.fetch.mock.calls.length, policy === "cancel" ? 1 : 2);
    assert.equal(f.fetch.mock.calls.filter(([, init]) => String(init?.body).includes("compaction_trigger")).length, 1);
    assert.doesNotMatch(JSON.stringify(f.notifications), /previous|first/);
  });
}
