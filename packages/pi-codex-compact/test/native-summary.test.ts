import assert from "node:assert/strict";
import {
  type AuthResult,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  PI_ATTRIBUTION,
} from "@earendil-works/pi-ai";
import {
  convertToLlm,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionBeforeCompactEvent,
  VERSION,
} from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { fallbackSummary } from "../src/checkpoint.js";
import { nativeSummary } from "../src/native-summary.js";
import { MAX_COMPACTION_ITEM_BYTES } from "../src/protocol.js";

const recovered = "  Original fact: 🐟\r\nunchanged  ";
const timestamp = new Date(1).toISOString();
const auth = {
  auth: {
    apiKey: "target-key",
    headers: { "x-target": "only", "x-deleted": null },
    baseUrl: "https://target.invalid/override",
  },
  env: { FIXTURE: "target-env" },
};
const user = (content: string) => ({ role: "user" as const, content, timestamp: 1 });

function fixture() {
  const faux = fauxProvider({
    api: "anthropic-messages",
    provider: "native",
    models: [{ id: "fixture", reasoning: true }],
  });
  const model = faux.getModel();
  const stream = vi.fn(faux.provider.streamSimple);
  const resolve = vi.fn<() => Promise<AuthResult | undefined>>(async () => auth);
  const registry = createModels();
  registry.setProvider({ ...faux.provider, auth: { apiKey: { name: "synthetic", resolve } }, streamSimple: stream });
  faux.setResponses([fauxAssistantMessage("Visible summary")]);
  const controller = new AbortController();
  const current = vi.fn(() => true);
  const previousSummary = fallbackSummary("old-checkpoint");
  const history = user("Visible history");
  const tail = user("Retained tail");
  const event: SessionBeforeCompactEvent = {
    type: "session_before_compact",
    reason: "manual",
    willRetry: false,
    signal: controller.signal,
    customInstructions: "Focus on tests",
    branchEntries: [
      {
        type: "compaction",
        id: "old",
        parentId: null,
        timestamp,
        summary: previousSummary,
        firstKeptEntryId: "old",
        tokensBefore: 300,
        details: { encrypted_content: "opaque-value" },
      },
      { type: "message", id: "visible", parentId: "old", timestamp, message: history },
      { type: "message", id: "cut", parentId: "visible", timestamp, message: tail },
    ],
    preparation: {
      previousSummary,
      messagesToSummarize: [history],
      firstKeptEntryId: "cut",
      tokensBefore: 90001,
      isSplitTurn: false,
      turnPrefixMessages: [],
      fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      settings: { enabled: true, reserveTokens: 15000, keepRecentTokens: 150 },
    },
  };
  const ctx = {
    model,
    modelRegistry: registry,
    thinkingLevel: "medium",
    getContextUsage: () => ({ tokens: null, percent: null, contextWindow: model.contextWindow }),
    getSystemPrompt: () => "Private system prompt",
  } as unknown as ExtensionContext;
  const retry = {
    enabled: false,
    maxRetries: 1,
    baseDelayMs: 0,
    provider: { maxRetries: 2, timeoutMs: 3600, maxRetryDelayMs: 150 },
  };
  const tools: { name: string; description: string; parameters: object }[] = [];
  const pi = {
    getSettings: () => ({ retry }),
    getActiveTools: () => tools.map((tool) => tool.name),
    getAllTools: () => tools,
  } as unknown as ExtensionAPI;
  const run = (text = recovered) => nativeSummary(ctx, event, text, controller.signal, current, pi);
  return { run, ctx, tools, model, tail, event, controller, current, retry, resolve, stream, faux };
}

test("Pi summarizes only the visible history with target auth, instructions and thinking; the prefix is verbatim", async () => {
  const { run, model, event, stream, resolve } = fixture();
  event.preparation.fileOps = {
    read: new Set(["read.ts", "edit.ts"]),
    edited: new Set(["edit.ts"]),
    written: new Set(["write.ts"]),
  };
  const before = structuredClone(event.preparation);
  const result = await run();
  assert.deepEqual(event.preparation, before);
  assert.equal(resolve.mock.calls.length, 1);
  assert.equal(stream.mock.calls.length, 1);
  const [target, context, options] = stream.mock.calls[0];
  assert.deepEqual(target, { ...model, baseUrl: auth.auth.baseUrl });
  assert.notEqual(model.baseUrl, target.baseUrl);
  assert.equal(options?.apiKey, auth.auth.apiKey);
  assert.deepEqual(options?.identity, {
    userAgent: "detailed",
    version: VERSION,
    client: "pi-coding-agent",
    attribution: PI_ATTRIBUTION,
  });
  assert.deepEqual(options?.headers, auth.auth.headers);
  assert.deepEqual(options?.env, auth.env);
  assert.equal(options?.reasoning, "medium");
  assert.equal(options?.signal, event.signal);
  assert.equal(options?.cacheRetention, "none");
  assert.ok(options?.sessionId);
  assert.equal(options.maxRetries, 2);
  assert.equal(options.timeoutMs, 3600);
  assert.equal(options.maxRetryDelayMs, 150);
  const payload = JSON.stringify(context);
  assert.match(payload, /Visible history/);
  assert.match(payload, /Additional focus: Focus on tests/);
  assert.doesNotMatch(
    payload,
    /previous-summary|old-checkpoint|opaque-value|Original fact|Retained tail|Private system prompt/,
  );
  assert.equal(
    result.summary,
    `${recovered}\n\nVisible summary\n\n<read-files>\nread.ts\n</read-files>\n\n<modified-files>\nedit.ts\nwrite.ts\n</modified-files>`,
  );
  assert.deepEqual(result.details, { readFiles: ["read.ts"], modifiedFiles: ["edit.ts", "write.ts"] });
  assert.equal(result.firstKeptEntryId, "cut");
  assert.equal(result.tokensBefore, 90001);
  assert.equal(result.usage?.output, 4);
});

for (const hasHistory of [true, false]) {
  test(`Pi split turn with ${hasHistory ? "visible" : "empty"} history retains the turn separator and usage`, async () => {
    const { run, event, stream, faux } = fixture();
    const prep = event.preparation;
    prep.isSplitTurn = true;
    prep.turnPrefixMessages = [user("Split prefix")];
    if (!hasHistory) prep.messagesToSummarize = [];
    faux.setResponses([...(hasHistory ? [fauxAssistantMessage("Past")] : []), fauxAssistantMessage("Turn")]);
    const result = await run();
    assert.equal(
      result.summary,
      `${recovered}\n\n${hasHistory ? "Past\n\n" : ""}---\n\n**Turn Context (split turn):**\n\nTurn`,
    );
    assert.equal(result.usage?.output, hasHistory ? 2 : 1);
    assert.equal(stream.mock.calls.length, hasHistory ? 2 : 1);
    const prompt = JSON.stringify(stream.mock.calls.at(-1)?.[1]);
    assert.match(prompt, /Split prefix/);
    assert.match(prompt, /Focus on tests/);
    assert.doesNotMatch(prompt, /old-checkpoint|Original fact|Visible history/);
  });
}

test("actual Pi summary request with instructions fits exactly; one token less blocks dispatch", async () => {
  const { run, event, ctx, model, stream, faux } = fixture();
  ctx.getContextUsage = () => undefined;
  event.customInstructions = "x".repeat(6000);
  await run();
  const bytes = Buffer.byteLength(JSON.stringify(stream.mock.calls[0][1].messages));
  model.contextWindow = event.preparation.settings.reserveTokens + 4096 + Math.ceil(bytes / 3);
  faux.setResponses([fauxAssistantMessage("ok")]);
  await run();
  model.contextWindow--;
  await assert.rejects(run(), /budget/);
  model.contextWindow++;
  model.inputLimits = { maxRequestBytes: bytes + 4095 };
  await assert.rejects(run(), /budget/);
  assert.equal(stream.mock.calls.length, 2);
});

test("combined summary, Pi wrapper, tail, prompt and reserve fit exactly; one token less rejects the proposal", async () => {
  const { run, ctx, event, tail, stream, faux } = fixture();
  const visible = "界".repeat(3000);
  const summary = `${recovered}\n\n${visible}`;
  const messages = convertToLlm([
    { role: "system", content: ctx.getSystemPrompt(), toolsAdded: [], toolsRemoved: [], timestamp: 0 },
    { role: "compactionSummary", summary, tokensBefore: event.preparation.tokensBefore, timestamp: 0 },
    tail,
  ]);
  let contextWindow =
    event.preparation.settings.reserveTokens + 4096 + Math.ceil(Buffer.byteLength(JSON.stringify(messages)) / 3);
  ctx.getContextUsage = () => ({ tokens: null, percent: null, contextWindow });
  faux.setResponses([fauxAssistantMessage(visible), fauxAssistantMessage(visible)]);
  assert.equal((await run()).summary, summary);
  contextWindow--;
  await assert.rejects(run(), /budget/);
  assert.equal(stream.mock.calls.length, 2);
});

test("even a large window cannot bypass the combined summary byte limit including file metadata", async () => {
  const { run, model, event, faux } = fixture();
  model.contextWindow = 10_000_000;
  event.preparation.fileOps.edited.add("file.ts");
  const suffix = "\n\n界\n\n<modified-files>\nfile.ts\n</modified-files>";
  const prefix = "x".repeat(MAX_COMPACTION_ITEM_BYTES - Buffer.byteLength(suffix));
  faux.setResponses([fauxAssistantMessage("界"), fauxAssistantMessage("界")]);
  assert.equal((await run(prefix)).summary, prefix + suffix);
  await assert.rejects(run(`${prefix}x`), /size limit/);
});

test("retained images count as images rather than base64 text; tool details are not provider input", async () => {
  const { run, model, tail, stream } = fixture();
  const data = "a".repeat(400_000);
  model.contextWindow = 100_000;
  Object.assign(tail, {
    role: "toolResult",
    content: [{ type: "image", mimeType: "image/png", data }],
    toolName: "read",
    toolCallId: "call",
    isError: false,
    details: { local: data },
  });
  model.inputLimits = { maxRequestBytes: 420_000 };
  assert.equal((await run()).summary, `${recovered}\n\nVisible summary`);
  model.inputLimits.maxRequestBytes = 390_000;
  await assert.rejects(run(), /budget/);
  assert.equal(stream.mock.calls.length, 1);
});

test("unknown limits and oversized known context fail before provider authentication", async () => {
  const { run, model, event, ctx, tools, tail, resolve } = fixture();
  model.contextWindow = Number.NaN;
  await assert.rejects(run(), /budget/);
  model.contextWindow = 20000;
  event.preparation.settings.reserveTokens = -1;
  await assert.rejects(run(), /budget/);
  event.preparation.settings.reserveTokens = 15000;
  await assert.rejects(run("界".repeat(1000)), /budget/);
  tail.content = "x".repeat(3000);
  await assert.rejects(run(), /budget/);
  tail.content = "tail";
  tools.push({ name: "test", description: "x".repeat(3000), parameters: {} });
  await assert.rejects(run(), /budget/);
  tools.pop();
  ctx.getSystemPrompt = () => "x".repeat(3000);
  await assert.rejects(run(), /budget/);
  assert.equal(resolve.mock.calls.length, 0);
});

test("Pi retries transient provider errors only when effective retry settings permit", async () => {
  const { run, retry, stream, faux } = fixture();
  const failure = fauxAssistantMessage("", { stopReason: "error", errorMessage: "terminated" });
  faux.setResponses([failure, failure, fauxAssistantMessage("retry succeeded")]);
  await assert.rejects(run(), /terminated/);
  retry.enabled = true;
  assert.equal((await run()).summary, `${recovered}\n\nretry succeeded`);
  assert.equal(stream.mock.calls.length, 3);
  assert.equal(stream.mock.calls[1][2]?.sessionId, stream.mock.calls[2][2]?.sessionId);
});

test("auth failure or stale ownership during auth prevents target dispatch", async () => {
  const { run, resolve, stream, current } = fixture();
  resolve.mockResolvedValueOnce(undefined);
  await assert.rejects(run());
  resolve.mockImplementationOnce(async () => {
    current.mockReturnValue(false);
    return auth;
  });
  await assert.rejects(run(), /ownership/);
  assert.equal(stream.mock.calls.length, 0);
});

test("abort or stale results cannot complete a proposal or dispatch a second split call", async () => {
  for (const abort of [false, true]) {
    const { run, event, controller, current, stream, faux } = fixture();
    event.preparation.isSplitTurn = true;
    event.preparation.turnPrefixMessages = [user("split")];
    faux.setResponses([
      () => {
        if (abort) controller.abort();
        else current.mockReturnValue(false);
        return fauxAssistantMessage("late");
      },
    ]);
    await assert.rejects(run());
    await assert.rejects(run());
    assert.equal(stream.mock.calls.length, 1);
  }
});

test("blank, aborted, partial or tool output cannot hide behind the recovered text or file list", async () => {
  const { run, event, faux } = fixture();
  event.preparation.fileOps.read.add("file");
  faux.setResponses([
    fauxAssistantMessage("  "),
    fauxAssistantMessage("partial", { stopReason: "aborted" }),
    fauxAssistantMessage("partial", { stopReason: "length" }),
    fauxAssistantMessage([fauxText("partial"), fauxToolCall("read", {})]),
  ]);
  for (let i = 0; i < 4; i++) await assert.rejects(run(), /incomplete/);
});

test("a completed history summary cannot mask an incomplete turn prefix", async () => {
  const { run, event, faux } = fixture();
  event.preparation.isSplitTurn = true;
  event.preparation.turnPrefixMessages = [user("unfinished")];
  faux.appendResponses([fauxAssistantMessage("", { stopReason: "length" })]);
  await assert.rejects(run(), /incomplete/);
});
