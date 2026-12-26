import assert from "node:assert/strict";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type Api, createAssistantMessageEventStream, type Model, type Provider } from "@earendil-works/pi-ai";
import { buildSessionContext, type ExtensionContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { createCheckpointDetails, fallbackSummary } from "../src/checkpoint.js";
import { PLAINTEXT_CHECKPOINT_TYPE } from "../src/checkpoint-portability.js";
import { createCodexCompactExtension } from "../src/codex-compact.js";
import { type CodexCompactSettingsState, DEFAULT_CODEX_COMPACT_SETTINGS } from "../src/settings.js";

const source: Model<Api> = {
  id: "source-model",
  name: "Source model",
  api: "openai-responses",
  provider: "custom",
  baseUrl: "https://issuer.example.test/v1",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 16_000,
};
const target: Model<Api> = { ...source, id: "target-model", provider: "openai", baseUrl: "https://api.openai.com/v1" };
const usage = {
  input: 100,
  output: 10,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 110,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function harness(options: { branch?: SessionEntry[]; cancelRecovery?: boolean; auth?: Promise<void> } = {}) {
  const mock = createMockPi();
  const kept: AgentMessage = { role: "user", content: "recent work", timestamp: 2 };
  const details = createCheckpointDetails({
    provider: source.provider,
    api: source.api,
    profile: "openai-responses-v1",
    modelId: source.id,
    protocol: "remote-v2",
    replacementHistory: [{ type: "compaction", encrypted_content: "opaque-only-issuer-can-decrypt" }],
    keptMessages: [kept],
    checkpointId: "issuer-checkpoint-fixture",
  });
  const entries: SessionEntry[] = options.branch ?? [
    {
      type: "message",
      id: "old",
      parentId: null,
      timestamp: new Date(1).toISOString(),
      message: { role: "user", content: "old task", timestamp: 1 },
    },
    { type: "message", id: "kept", parentId: "old", timestamp: new Date(2).toISOString(), message: kept },
    {
      type: "compaction",
      id: "checkpoint",
      parentId: "kept",
      timestamp: new Date(3).toISOString(),
      summary: fallbackSummary(details.checkpointId),
      firstKeptEntryId: "kept",
      tokensBefore: 1000,
      details,
    },
    {
      type: "message",
      id: "question",
      parentId: "checkpoint",
      timestamp: new Date(4).toISOString(),
      message: { role: "user", content: "Continue and recall the project code.", timestamp: 4 },
    },
  ];
  const state: CodexCompactSettingsState = {
    kind: "loaded",
    path: "fixture",
    settings: { ...DEFAULT_CODEX_COMPACT_SETTINGS, protocol: "remote-v2" as const },
    document: {},
  };
  if (options.cancelRecovery) state.settings.checkpointRecovery = "cancel";
  const issuer = {
    available: true,
    fail: false,
    block: false,
    status: 200,
    invalid: false,
    release: undefined as (() => void) | undefined,
  };
  let started!: () => void;
  const requestStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const calls: Array<{ provider: string; payload: unknown }> = [];
  const summary = "Portable checkpoint: the project code is VIOLET-5831. Continue the pending validation.";
  const provider: Provider = {
    id: source.provider,
    name: "Issuer",
    auth: {} as Provider["auth"],
    getModels: () => [source],
    stream(model, context, options) {
      const stream = createAssistantMessageEventStream();
      void (async () => {
        try {
          assert.equal(options?.apiKey, "custom-fixture-key");
          const input = context.messages.map((message) => ({
            role: "user",
            content: [
              {
                type: "input_text",
                text:
                  typeof message.content === "string"
                    ? message.content
                    : message.content
                        .filter((part) => part.type === "text")
                        .map((part) => part.text)
                        .join("\n"),
              },
            ],
          }));
          const payload = await options?.onPayload?.({ model: model.id, input }, model);
          calls.push({ provider: model.provider, payload });
          const response = await options?.fetch?.(`${source.baseUrl}/responses`, {
            method: "POST",
            signal: options.signal,
          });
          if (!response?.ok) throw new Error("503: fixture provider failure");
          if (issuer.invalid) throw new Error("503: malformed output after HTTP 200");
          const output = [{ type: "message", role: "assistant", content: [{ type: "output_text", text: summary }] }];
          await options?.onProviderStreamEvent?.(
            { type: "response.completed", response: { status: "completed", output } },
            model,
          );
          const message = {
            role: "assistant" as const,
            api: model.api,
            provider: model.provider,
            model: model.id,
            content: [{ type: "text" as const, text: summary }],
            usage,
            stopReason: "stop" as const,
            timestamp: 5,
          };
          stream.push({ type: "done", reason: "stop", message });
          stream.end(message);
        } catch (error) {
          const message = {
            role: "assistant" as const,
            api: model.api,
            provider: model.provider,
            model: model.id,
            content: [],
            usage,
            stopReason: "error" as const,
            errorMessage: String(error),
            timestamp: 5,
          };
          stream.push({ type: "error", reason: "error", error: message });
          stream.end(message);
        }
      })();
      return stream;
    },
    streamSimple() {
      throw new Error("not used");
    },
  };
  createCodexCompactExtension({
    settingsRuntime: {
      get: () => state,
      async reload() {
        return state;
      },
      async update(patch) {
        state.settings = { ...state.settings, ...patch };
        state.document = { ...state.document, ...patch };
        return state;
      },
      async flush() {},
    },
    fetch: async (_input, init) => {
      started();
      if (issuer.block)
        return new Promise<Response>((resolve, reject) => {
          issuer.release = () => resolve(new Response("fixture"));
          if (init?.signal?.aborted) reject(init.signal.reason);
          else init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        });
      return new Response("fixture", { status: issuer.fail ? 500 : issuer.status });
    },
  })(mock.pi);
  let aborted = false;
  const controller = new AbortController();
  const { ctx, notifications } = createMockContext({
    model: target,
    signal: controller.signal,
    hasUI: true,
    abort: () => {
      aborted = true;
    },
    getSystemPrompt: () => "Preserve the task.",
    sessionManager: { getSessionId: () => "session", getBranch: () => entries, getEntries: () => entries },
    modelRegistry: {
      find: (providerId: string, modelId: string) =>
        issuer.available && providerId === source.provider && modelId === source.id ? source : undefined,
      getProvider: (providerId: string) =>
        providerId === source.provider || providerId === target.provider ? provider : undefined,
      getApiKeyAndHeaders: async (model: Model<Api>) => {
        if (model.provider === source.provider) await options.auth;
        return { ok: true, apiKey: `${model.provider}-fixture-key` };
      },
    },
  });
  const replay = async () => {
    const messages = buildSessionContext(entries).messages;
    const projected = (await mock.events.get("context_with_system")?.[0]?.(
      { type: "context_with_system", messages },
      ctx,
    )) as { messages: AgentMessage[] } | undefined;
    const input = (projected?.messages ?? messages).map((message) => ({
      role: "user",
      content: [
        {
          type: "input_text",
          text:
            message.role === "compactionSummary"
              ? message.summary
              : "content" in message && typeof message.content === "string"
                ? message.content
                : "content" in message && Array.isArray(message.content)
                  ? message.content
                      .filter((part) => part.type === "text")
                      .map((part) => part.text)
                      .join("\n")
                  : "",
        },
      ],
    }));
    const payload = { model: target.id, instructions: "stable system", tools: [], input };
    return (
      (await mock.events.get("before_provider_request")?.[0]?.({ type: "before_provider_request", payload }, ctx)) ??
      payload
    );
  };
  const persist = () => {
    for (const [index, entry] of mock.entries.entries()) {
      const id = `portable-${index}`;
      if (entries.some((candidate) => candidate.id === id)) continue;
      entries.push({
        type: "custom",
        id,
        parentId: entries.at(-1)?.id ?? null,
        timestamp: new Date(5 + index).toISOString(),
        customType: entry.customType,
        data: entry.data,
      });
    }
  };
  return {
    mock,
    entries,
    ctx,
    controller,
    issuer,
    requestStarted,
    state,
    calls,
    notifications,
    replay,
    persist,
    summary,
    get aborted() {
      return aborted;
    },
  };
}

test("custom checkpoint is summarized by its issuer before dispatch to openai", async () => {
  const h = harness();
  const payload = await h.replay();
  const body = JSON.stringify(payload);
  const response = body.includes("opaque-only-issuer-can-decrypt")
    ? Response.json(
        {
          error: { code: "invalid_encrypted_content", message: "Encrypted content could not be decrypted or parsed." },
        },
        { status: 400 },
      )
    : Response.json({ output_text: "VIOLET-5831" });
  assert.equal(response.status, 200, "The target must never receive the issuer's opaque checkpoint");
  assert.match(body, /VIOLET-5831/);
  assert.doesNotMatch(body, /custom-fixture-key/);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].provider, source.provider);
  assert.match(JSON.stringify(h.calls[0].payload), /opaque-only-issuer-can-decrypt/);
  assert.equal(h.aborted, false);
});

test("persisted plaintext transfer survives reload, resume and fork without issuer access", async () => {
  const h = harness();
  const original = structuredClone(h.entries);
  await h.replay();
  h.persist();
  const payload = await h.replay();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.entries.slice(0, original.length), original);
  for (const branch of [h.entries, structuredClone(h.entries), structuredClone(h.entries)]) {
    const loaded = harness({ branch });
    loaded.issuer.available = false;
    assert.deepEqual(await loaded.replay(), payload);
    assert.equal(loaded.calls.length, 0);
    assert.equal(loaded.aborted, false);
  }
});

for (const failure of ["unavailable", "request", "disabled"] as const) {
  test(`provider transfer ${failure} stops the request and preserves the checkpoint`, async () => {
    const h = harness({ cancelRecovery: failure === "disabled" });
    h.issuer.available = failure !== "unavailable";
    h.issuer.fail = failure === "request";
    const before = structuredClone(h.entries);
    const payload = await h.replay();
    assert.equal(h.aborted, true);
    assert.doesNotMatch(JSON.stringify(payload), /opaque-only-issuer-can-decrypt/);
    assert.deepEqual(h.entries, before);
    assert.equal(h.mock.entries.length, 0);
    assert.ok(h.notifications.some(({ message }) => message.includes("request stopped and history preserved")));
  });
}

for (const stop of ["cancel", "deadline"] as const) {
  test(`blocked issuer authentication stops replay on ${stop} without publishing a transfer`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const auth = Promise.withResolvers<void>();
    try {
      const h = harness({ auth: auth.promise });
      const replay = h.replay();
      if (stop === "cancel") h.controller.abort();
      else await vi.advanceTimersByTimeAsync(DEFAULT_CODEX_COMPACT_SETTINGS.requestTimeoutMs);
      await replay;
      assert.equal(h.aborted, true);
      if (stop === "deadline") assert.match(h.notifications.at(-1)?.message ?? "", /history preserved/);
      else assert.deepEqual(h.notifications, []);
      assert.equal(vi.getTimerCount(), 0);
      auth.resolve();
      await vi.advanceTimersByTimeAsync(0);
      assert.equal(h.calls.length, 0);
      assert.equal(h.mock.entries.length, 0);
    } finally {
      vi.useRealTimers();
    }
  });
}

test("model change during a transfer aborts without publishing its summary", async () => {
  const h = harness();
  h.issuer.block = true;
  const pending = h.replay();
  await h.requestStarted;
  await h.mock.events.get("model_select")?.[0]?.({ type: "model_select", model: { ...target, id: "another" } }, h.ctx);
  await pending;
  assert.equal(h.aborted, true);
  assert.equal(h.mock.entries.length, 0);
});

test("same-provider model switch keeps opaque replay and does not request a plaintext summary", async () => {
  const h = harness();
  Object.assign(h.ctx, { model: { ...source, id: "another-source-model" } });
  const payload = await h.replay();
  assert.match(JSON.stringify(payload), /opaque-only-issuer-can-decrypt/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.aborted, false);
});

test("compaction after provider change recovers through the issuer without sending opaque state to the target", async () => {
  const h = harness();
  const before = structuredClone(h.entries);
  const result = (await h.mock.events.get("session_before_compact")?.[0]?.(
    {
      type: "session_before_compact",
      reason: "manual",
      willRetry: false,
      signal: new AbortController().signal,
      branchEntries: h.entries,
      preparation: {
        firstKeptEntryId: "question",
        tokensBefore: 1000,
        settings: { reserveTokens: 1000 },
        fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      },
    },
    h.ctx,
  )) as { compaction: { summary: string; details: unknown } };
  assert.match(result.compaction.summary, /VIOLET-5831/);
  assert.deepEqual(result.compaction.details, { readFiles: [], modifiedFiles: [] });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].provider, source.provider);
  assert.deepEqual(h.entries, before);
});

for (const cancellation of ["abort", "reload", "branch"] as const) {
  test(`${cancellation} during issuer recovery cannot persist a stale transfer`, async () => {
    const h = harness();
    h.issuer.block = true;
    const pending = h.replay();
    await h.requestStarted;
    if (cancellation === "abort") h.controller.abort();
    if (cancellation === "reload")
      await h.mock.events.get("session_shutdown")?.[0]?.({ type: "session_shutdown", reason: "reload" }, h.ctx);
    if (cancellation === "branch") {
      h.entries.push({
        type: "message",
        id: "replacement",
        parentId: "question",
        timestamp: new Date(6).toISOString(),
        message: { role: "user", content: "Replacement branch work", timestamp: 6 },
      });
      h.issuer.release?.();
    }
    await pending;
    assert.equal(h.mock.entries.length, 0);
    assert.equal(h.aborted, true);
  });
}

test("a saved summary for a different checkpoint cannot authorize a foreign replay", async () => {
  const h = harness();
  await h.replay();
  h.persist();
  const saved = h.entries.at(-1);
  assert.ok(saved && saved.type === "custom");
  saved.data = { ...(saved.data as object), checkpointId: "different-checkpoint" };
  const reloaded = harness({ branch: h.entries });
  reloaded.issuer.available = false;
  await reloaded.replay();
  assert.equal(reloaded.aborted, true);
  assert.equal(reloaded.mock.entries.length, 0);
});

function nativeFixture(branch?: SessionEntry[], auth?: Promise<void>) {
  const h = harness({ branch, auth });
  const ctx: ExtensionContext = h.ctx;
  const model = { ...target, api: "anthropic-messages" };
  const streamSimple = vi.fn(() => {
    const stream = createAssistantMessageEventStream();
    stream.push({
      type: "done",
      reason: "stop",
      message: {
        role: "assistant",
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: [{ type: "text", text: "Native result" }],
        usage,
        stopReason: "stop",
        timestamp: 5,
      },
    });
    return stream;
  });
  const provider = { id: model.provider, streamSimple };
  const registry = ctx.modelRegistry;
  const { find, getProvider } = registry;
  Object.assign(registry, {
    find: (id: string, name: string) => {
      const result = id === model.provider && name === model.id ? model : find(id, name);
      // Pi can rebuild catalog models for each lookup, e.g. models.json overlays.
      return result && { ...result };
    },
    getProvider: (id: string) => (id === model.provider ? provider : getProvider(id)),
    streamSimple,
  });
  const select = vi.fn<ExtensionContext["ui"]["select"]>(async () => undefined);
  ctx.ui.select = select;
  ctx.model = model;
  h.state.document = { checkpointRecovery: "summarize" };
  Object.assign(h.mock.pi, { getSettings: () => ({ retry: { enabled: false } }) });
  const invoke = (type: string, fields: object = {}) => h.mock.events.get(type)?.[0]?.({ type, ...fields }, ctx);
  const compact = (reason = "manual", options: object = {}) => {
    const previous = h.entries.find((entry) => entry.type === "compaction");
    const messages = buildSessionContext(h.entries).messages.filter((m) => m.role !== "compactionSummary");
    return invoke("session_before_compact", {
      reason,
      signal: h.controller.signal,
      branchEntries: h.entries,
      customInstructions: "Native instructions",
      preparation: {
        firstKeptEntryId: "question",
        previousSummary: previous?.summary,
        messagesToSummarize: messages.slice(0, -1),
        turnPrefixMessages: [],
        isSplitTurn: false,
        tokensBefore: 1000,
        settings: { reserveTokens: 1000 },
        fileOps: { read: new Set(), written: new Set(), edited: new Set() },
        ...options,
      },
    });
  };
  const changeSetting = async (label: string) => {
    const choices = ["Settings", label];
    const { ui } = createMockContext({ select: async () => choices.shift() }).ctx;
    await h.mock.commands.get("codex-compact")?.handler("", { ...ctx, ui });
  };
  return { ...h, ctx, invoke, compact, select, streamSimple, changeSetting };
}

test("native consumers share one checkpoint-only request and a stable projected prefix", async () => {
  const h = nativeFixture();
  h.issuer.block = true;
  await h.invoke("model_select", { model: h.ctx.model });
  assert.equal(h.calls.length, 0);
  const work = h.replay();
  await h.requestStarted;
  const compact = h.compact();
  h.issuer.release?.();
  const text = JSON.stringify(await work);
  assert.match(text, /VIOLET-5831/);
  assert.doesNotMatch(text, /PI_CODEX_REMOTE_CHECKPOINT|opaque-only-issuer|custom-fixture-key/);
  assert.equal(
    ((await compact) as { compaction: { summary: string } }).compaction.summary,
    `${h.summary}\n\nNative result`,
  );
  assert.equal(h.mock.entries.length, 1);
  h.persist();
  assert.equal(JSON.stringify(await h.replay()), text);
  assert.equal(h.calls.length, 1);
  const issuer = JSON.stringify(h.calls[0].payload);
  assert.match(issuer, /opaque-only-issuer/);
  assert.doesNotMatch(
    issuer,
    /Preserve the task|Native instructions|recent work|recall the project|openai-fixture-key/,
  );
  assert.deepEqual(h.select.mock.calls, []);
  for (const patch of [{ entryId: "wrong" }, { checkpointId: "wrong" }, {}]) {
    const branch = structuredClone(h.entries);
    const saved = branch.at(-1);
    assert.ok(saved?.type === "custom" && saved.customType === PLAINTEXT_CHECKPOINT_TYPE);
    saved.data = { ...(saved.data as object), ...patch };
    const resumed = nativeFixture(branch);
    resumed.issuer.available = false;
    assert.equal(JSON.stringify(await resumed.replay()).includes("VIOLET-5831"), Object.keys(patch).length === 0);
    assert.equal(resumed.calls.length, 0);
  }
});

for (const change of [
  "omitted",
  "missing",
  "invalid",
  "cancel",
  "no model",
  "virtual",
  "other endpoint",
  "malformed",
  "edited",
] as const) {
  test(`native ${change}: neither cold nor saved plaintext permits disclosure or replacement`, async () => {
    const h = nativeFixture();
    const entry = h.entries[2];
    const kept = h.entries[1];
    assert.ok(entry.type === "compaction" && kept.type === "message");
    if (change === "omitted") h.state.document = {};
    if (change === "invalid" || change === "missing") h.state.kind = change;
    if (change === "cancel") h.state.settings.checkpointRecovery = "cancel";
    if (change === "no model") h.ctx.model = undefined;
    if (change === "virtual") h.ctx.model = { ...target, api: "pi-virtual" };
    if (change === "other endpoint")
      h.ctx.model = { ...target, api: "anthropic-messages", baseUrl: "https://other.invalid" };
    if (change === "malformed") Object.assign(entry.details as object, { version: 99 });
    if (change === "edited") Object.assign(kept.message, { content: "unexpected edit" });
    for (const warm of [false, true]) {
      if (warm) {
        h.mock.entries.push({
          customType: PLAINTEXT_CHECKPOINT_TYPE,
          data: { entryId: entry.id, checkpointId: "issuer-checkpoint-fixture", summary: h.summary },
        });
        h.persist();
      }
      const payload = JSON.stringify(await h.replay());
      assert.doesNotMatch(payload, /VIOLET|opaque-only-issuer|PI_CODEX_REMOTE_CHECKPOINT/);
      assert.match(payload, /recall the project/);
      assert.deepEqual(await h.compact(), { cancel: true });
    }
    assert.equal(h.calls.length + h.select.mock.calls.length + h.streamSimple.mock.calls.length, 0);
  });
}

test("native switch and cancellation explain how to recover without enabling recovery implicitly", async () => {
  const h = nativeFixture();
  h.state.document = {};
  await h.invoke("model_select", { model: h.ctx.model });
  assert.match(h.notifications.at(-1)?.message ?? "", /Summarize.*\/codex-compact.*issuer.*\/tree/);
  assert.deepEqual(await h.compact(), { cancel: true });
  assert.match(h.notifications.at(-1)?.message ?? "", /cancelled.*issuer.*\/tree/);
  assert.equal(h.calls.length + h.select.mock.calls.length, 0);
});

for (const mode of ["rpc", "json", "print"] as const) {
  test(`authorized ${mode} handoff does not require a dialog`, async () => {
    const h = nativeFixture();
    h.ctx.mode = mode;
    h.ctx.hasUI = mode === "rpc";
    assert.match(JSON.stringify(await h.compact()), /VIOLET/);
    assert.equal(h.calls.length, 1);
    assert.equal(h.select.mock.calls.length, 0);
  });
}

test("a switch during routing cannot put saved plaintext into a previously selected virtual request", async () => {
  const h = nativeFixture();
  await h.replay();
  h.persist();
  const selected = h.ctx.model;
  h.ctx.model = { ...target, api: "pi-virtual" };
  await h.invoke("turn_start");
  h.ctx.model = selected;
  await h.invoke("model_select", { model: selected });
  assert.doesNotMatch(JSON.stringify(await h.replay()), /VIOLET/);
  assert.deepEqual(await h.compact("threshold"), { cancel: true });
  await h.invoke("turn_start");
  assert.match(JSON.stringify(await h.replay()), /VIOLET/);
  assert.equal(h.calls.length, 1);
});

test("disabled extension and an ordinary native branch leave Pi in control", async () => {
  const disabled = nativeFixture();
  disabled.state.settings.enabled = false;
  const ordinary = nativeFixture(disabled.entries.filter((e) => e.type !== "compaction"));
  for (const h of [disabled, ordinary]) {
    assert.equal(await h.compact(), undefined);
    assert.equal(h.calls.length, 0);
  }
});

test("v4 retains only the uncompressed suffix once and refuses a changed cut", async () => {
  const h = nativeFixture();
  const entry = h.entries[2];
  assert.ok(entry.type === "compaction");
  const pending = {
    ...h.entries[3],
    id: "suffix",
    parentId: "kept",
    message: { role: "user" as const, content: "Suffix text", timestamp: 3 },
  };
  h.entries.splice(2, 0, pending);
  entry.parentId = "suffix";
  Object.assign(entry.details as object, { version: 4, compactedThroughEntryId: "kept" });
  const payload = JSON.stringify(await h.replay());
  assert.equal(payload.match(/Suffix text/g)?.length, 1);
  assert.match(payload, /VIOLET/);
  assert.doesNotMatch(payload, /recent work/);
  h.persist();
  Object.assign(entry.details as object, { compactedThroughEntryId: "nonexistent" });
  assert.doesNotMatch(JSON.stringify(await h.replay()), /VIOLET/);
  assert.deepEqual(await h.compact(), { cancel: true });
  assert.equal(h.calls.length, 1);
});

for (const change of ["revoked", "model", "shutdown", "branch", "replacement", "abort"] as const) {
  test(`native recovery discards late completion after ${change}`, async () => {
    const h = nativeFixture();
    h.issuer.block = true;
    const pending = h.compact();
    await h.requestStarted;
    if (change === "revoked") h.state.document = {};
    if (change === "model") await h.invoke("model_select", { model: { ...target, id: "new" } });
    if (change === "shutdown") await h.invoke("session_shutdown", { reason: "reload" });
    if (change === "branch") h.entries.pop();
    if (change === "replacement") Object.assign(h.entries[2], { summary: "Replaced" });
    if (change === "abort") h.controller.abort();
    h.issuer.release?.();
    assert.deepEqual(await pending, { cancel: true });
    assert.equal(h.select.mock.calls.length + h.streamSimple.mock.calls.length + h.mock.entries.length, 0);
  });
}

for (const changed of ["catalog", "credentials"] as const) {
  test(`a different issuer endpoint from ${changed} cancels before dispatch`, async () => {
    const h = nativeFixture();
    const registry = h.ctx.modelRegistry;
    const { find } = registry;
    const baseUrl = "https://another-issuer.invalid";
    registry.getApiKeyAndHeaders = async () => {
      if (changed === "catalog") {
        registry.find = (provider, id) => (provider === source.provider ? { ...source, baseUrl } : find(provider, id));
        return { ok: true, apiKey: "custom-fixture-key" };
      }
      return { ok: true, apiKey: "custom-fixture-key", baseUrl };
    };
    assert.deepEqual(await h.compact(), { cancel: true });
    assert.equal(h.calls.length + h.select.mock.calls.length + h.mock.entries.length, 0);
  });
}

test("issuer auth deadline prevents late dispatch and cancels, not a 503 fallback", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const auth = Promise.withResolvers<void>();
  try {
    const h = nativeFixture(undefined, auth.promise);
    const pending = h.compact();
    await vi.advanceTimersByTimeAsync(h.state.settings.requestTimeoutMs);
    assert.deepEqual(await pending, { cancel: true });
    auth.resolve();
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(h.calls.length + h.select.mock.calls.length + h.mock.entries.length + vi.getTimerCount(), 0);
  } finally {
    vi.useRealTimers();
  }
});

for (const failure of ["auth", "invalid", "ambiguous", "rpc", "json", "print", "no UI"] as const) {
  test(`native ${failure} cannot authorize a lossy fallback`, async () => {
    const h = nativeFixture();
    h.issuer.status = failure === "auth" ? 401 : failure === "invalid" ? 200 : failure === "ambiguous" ? 500 : 503;
    h.issuer.invalid = failure === "invalid";
    if (failure === "rpc" || failure === "json" || failure === "print") h.ctx.mode = failure;
    if (failure === "no UI") h.ctx.hasUI = false;
    assert.deepEqual(await h.compact(), { cancel: true });
    assert.equal(h.calls.length, 1);
    assert.equal(h.select.mock.calls.length + h.streamSimple.mock.calls.length + h.mock.entries.length, 0);
  });
}

test("invalid recovery is not retried within the same run and cannot prompt for loss", async () => {
  const h = nativeFixture();
  h.issuer.invalid = true;
  await h.replay();
  await h.replay();
  assert.deepEqual(await h.compact("threshold"), { cancel: true });
  assert.equal(h.calls.length, 1);
  assert.equal(h.select.mock.calls.length + h.mock.entries.length, 0);
  await h.invoke("agent_settled");
  h.issuer.invalid = false;
  assert.match(JSON.stringify(await h.replay()), /VIOLET/);
  assert.equal(h.calls.length, 2);
});

for (const idle of [false, true]) {
  test(`revoking native recovery blocks a captured ${idle ? "idle" : "streaming"} cache refresh`, async () => {
    const h = nativeFixture();
    const warm = () => h.invoke("cache_warming_decision", { action: "warm" });
    assert.match(JSON.stringify(await h.replay()), /VIOLET/);
    h.persist();
    if (idle) await h.invoke("agent_settled");
    assert.equal(await warm(), undefined);
    await h.changeSetting("Checkpoint recovery");
    assert.equal(h.state.settings.checkpointRecovery, "cancel");
    assert.deepEqual(await warm(), { action: "stop" });
    assert.equal(h.calls.length, 1);
    h.entries.splice(2);
    assert.equal(await warm(), undefined);
  });
}

test("cache warming cannot resend a native projection to a changed target", async () => {
  const h = nativeFixture();
  await h.replay();
  h.persist();
  const cached = h.entries.pop();
  assert.ok(cached);
  assert.deepEqual(await h.invoke("cache_warming_decision", { action: "warm" }), { action: "stop" });
  h.entries.push(cached);
  assert.ok(h.ctx.model);
  h.ctx.model.baseUrl = "https://other.example.test/v1";
  assert.deepEqual(await h.invoke("cache_warming_decision", { action: "warm" }), { action: "stop" });
});

test("a settings save does not reissue recovery or reopen a dismissed 503 prompt in the same run", async () => {
  const h = nativeFixture();
  h.issuer.status = 503;
  assert.deepEqual(await h.compact("threshold"), { cancel: true });
  await h.changeSetting("Fallback notifications");
  assert.equal(h.state.settings.notifyOnFallback, false);
  await h.replay();
  assert.deepEqual(await h.compact("overflow"), { cancel: true });
  assert.equal(h.select.mock.calls.length, 1);
  assert.equal(h.calls.length, 1);
  await h.invoke("agent_settled");
  assert.deepEqual(await h.compact("threshold"), { cancel: true });
  assert.equal(h.select.mock.calls.length, 2);
  assert.equal(h.calls.length, 2);
});

test("dismissal consumes only this run's 503 choice; manual retry may ask again", async () => {
  const h = nativeFixture();
  h.issuer.status = 503;
  await h.replay();
  assert.equal(h.select.mock.calls.length, 0);
  assert.deepEqual(await h.compact("threshold"), { cancel: true });
  assert.deepEqual(await h.compact("overflow"), { cancel: true });
  assert.equal(h.select.mock.calls.length, 1);
  assert.equal(h.calls.length, 1);
  h.select.mockImplementationOnce(async (_title, choices) => choices[1]);
  assert.equal(await h.compact(), undefined);
  assert.equal(h.select.mock.calls.length, 2);
  assert.equal(h.mock.entries.length, 0);
});

test("a manual 503 refusal does not suppress recovery on the next healthy turn", async () => {
  const h = nativeFixture();
  h.issuer.status = 503;
  assert.deepEqual(await h.compact(), { cancel: true });
  await h.invoke("session_compact_failed", { reason: "manual" });
  h.issuer.status = 200;
  assert.match(JSON.stringify(await h.replay()), /VIOLET/);
  assert.equal(h.calls.length, 2);
  assert.equal(h.select.mock.calls.length, 1);
});

test("a newly available summary invalidates loss consent while the dialog is open", async () => {
  const h = nativeFixture();
  h.issuer.status = 503;
  h.select.mockImplementation(async (_title, choices) => {
    h.mock.entries.push({
      customType: PLAINTEXT_CHECKPOINT_TYPE,
      data: { entryId: "checkpoint", checkpointId: "issuer-checkpoint-fixture", summary: h.summary },
    });
    h.persist();
    return choices[1];
  });
  assert.deepEqual(await h.compact(), { cancel: true });
  assert.equal(h.select.mock.calls.length, 1);
  assert.match(JSON.stringify(await h.replay()), /VIOLET/);
});

test("an open 503 choice is abortable and a late yes cannot replace the checkpoint", async () => {
  const h = nativeFixture();
  h.issuer.status = 503;
  const opened = Promise.withResolvers<AbortSignal>();
  const answer = Promise.withResolvers<string>();
  h.select.mockImplementation(async (_title, _choices, options) => {
    opened.resolve(options?.signal as AbortSignal);
    return answer.promise;
  });
  const pending = h.compact();
  const signal = await opened.promise;
  await h.invoke("session_tree");
  assert.ok(signal.aborted);
  answer.resolve("Compact visible messages only");
  assert.deepEqual(await pending, { cancel: true });
  assert.equal(h.mock.entries.length, 0);
});
