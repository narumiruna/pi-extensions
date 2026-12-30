import assert from "node:assert/strict";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { type AssistantMessageEvent, normalizeContext, type Provider } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Check } from "typebox/value";
import { afterEach, beforeEach, test, vi } from "vitest";
import { createMock, outcomeSchema, validateReply } from "./mock.js";

beforeEach(() => {
  vi.useFakeTimers({ fakeNodeBuiltins: true });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network request")));
});
afterEach(() => {
  const calls = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  assert.equal(calls, 0);
});

function setup() {
  const log: string[] = [];
  const statuses: number[] = [];
  const mock = createMock((event) => log.push(event));
  const model = mock.faux.getModel();
  const context = normalizeContext({ messages: [{ role: "user", content: "private prompt", timestamp: 0 }] });
  function request(signal?: AbortSignal) {
    const stream = mock.faux.provider.streamSimple(model, context, {
      signal,
      onResponse({ status }) {
        statuses.push(status);
      },
    });
    const events: AssistantMessageEvent[] = [];
    const result = (async () => {
      for await (const event of stream) events.push(event);
      return stream.result();
    })();
    return { events, result };
  }
  return { mock, request, log, statuses };
}

test("validates the outcome and text together before consuming a request", async () => {
  const { mock, request } = setup();
  const { result } = request();
  assert.equal(Check(outcomeSchema, undefined), false);
  assert.equal(Check(outcomeSchema, "unknown"), false);
  assert.throws(() => validateReply({}), /reply requires text/);
  for (const outcome of ["text", "stream"] as const) {
    assert.ok(Check(outcomeSchema, outcome));
    assert.throws(() => validateReply({ outcome }), /requires text/);
  }
  for (const outcome of ["http429", "http500", "timeout", "empty", "tool"] as const) {
    assert.ok(Check(outcomeSchema, outcome));
    assert.throws(() => mock.reply({ outcome, text: "unexpected" }), /accept text/);
  }
  assert.ok(Check(outcomeSchema, "disconnect"));
  assert.throws(() => validateReply({ outcome: "disconnect", text: "" }), /requires text/);
  assert.equal(mock.pending, 1);
  mock.reply({ outcome: "empty" });
  assert.partialDeepStrictEqual(await result, { stopReason: "stop", content: [] });
});

test("consumes one FIFO request synchronously and keeps ordinary faux deltas unpaced", async () => {
  const { mock, request, log } = setup();
  const first = request();
  const second = request();
  const text = "private assistant response long enough for multiple deltas";
  assert.equal(mock.pending, 2);
  assert.equal(mock.reply({ text }), undefined);
  assert.equal(mock.pending, 1);
  assert.equal(mock.reply({ outcome: "text", text: "second" }), undefined);
  assert.equal(mock.pending, 0);
  assert.equal(mock.reply({ text: "late" }), "No mock request is waiting for a reply.");
  assert.deepEqual((await first.result).content, [{ type: "text", text }]);
  assert.ok(first.events.filter((event) => event.type === "text_delta").length > 1);
  assert.deepEqual((await second.result).content, [{ type: "text", text: "second" }]);
  assert.deepEqual(log, ["model.request", "model.request", "model.reply", "model.reply"]);
});

test("streams progressive deltas on a fixed cadence without splitting graphemes", async () => {
  const { mock, request } = setup();
  const { result, events } = request();
  const text = "👩‍💻你é";
  mock.reply({ outcome: "stream", text });
  await vi.advanceTimersByTimeAsync(119);
  assert.partialDeepStrictEqual(events.at(-1), { type: "text_delta", delta: "👩‍💻" });
  await vi.advanceTimersByTimeAsync(1);
  assert.partialDeepStrictEqual(events.at(-1), { type: "text_delta", delta: "你" });
  await vi.advanceTimersByTimeAsync(120);
  assert.deepEqual((await result).content, [{ type: "text", text }]);
  assert.deepEqual(
    events.map((event) => event.type),
    ["start", "text_start", "text_delta", "text_delta", "text_delta", "text_end", "done"],
  );
});

test("bounds the delay for a maximum-length stream to seven intervals", async () => {
  const { mock, request } = setup();
  const { result, events } = request();
  const text = "x".repeat(8192);
  mock.reply({ outcome: "stream", text });
  await vi.advanceTimersByTimeAsync(7 * 120);
  assert.equal(events.at(-1)?.type, "done");
  assert.equal(events.filter((event) => event.type === "text_delta").length, 8);
  assert.deepEqual((await result).content, [{ type: "text", text }]);
});

for (const [outcome, status, errorMessage] of [
  ["http429", 429, "Simulated HTTP 429 (Too Many Requests)."],
  ["http500", 500, "Simulated HTTP 500 (Internal Server Error)."],
  ["timeout", undefined, "Simulated provider timeout."],
] as const) {
  test(`reports a simulated ${outcome} and accepts the next request`, async () => {
    const { mock, request, statuses, log } = setup();
    const { result, events } = request();
    mock.reply({ outcome });
    if (outcome === "timeout") {
      await vi.advanceTimersByTimeAsync(299);
      assert.deepEqual(events, []);
      await vi.advanceTimersByTimeAsync(1);
    }
    assert.partialDeepStrictEqual(await result, { stopReason: "error", content: [], errorMessage });
    assert.deepEqual(statuses, status ? [status] : []);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, "error");
    const next = request();
    mock.reply({ text: "recovered" });
    assert.equal((await next.result).stopReason, "stop");
    assert.deepEqual(log, ["model.request", "model.reply", "model.request", "model.reply"]);
  });
}

test("disconnect emits partial text before a terminal error, not a successful completion", async () => {
  const { mock, request } = setup();
  for (const text of [undefined, "custom partial"]) {
    const { result, events } = request();
    mock.reply({ outcome: "disconnect", text });
    await vi.advanceTimersByTimeAsync(119);
    assert.partialDeepStrictEqual(events.at(-1), { type: "text_delta", delta: text ?? "Partial response" });
    await vi.advanceTimersByTimeAsync(1);
    assert.partialDeepStrictEqual(await result, {
      stopReason: "error",
      errorMessage: "Simulated provider disconnect.",
      content: [{ type: "text", text: text ?? "Partial response" }],
    });
    assert.equal(events.at(-1)?.type, "error");
  }
});

test("cancellation removes only its own request, stops delayed replies, and leaves no timers", async () => {
  const { mock, request, log } = setup();
  for (const stage of ["before", "waiting", "stream", "timeout", "disconnect"] as const) {
    const controller = new AbortController();
    if (stage === "before") controller.abort();
    const cancelled = request(controller.signal);
    if (stage === "stream") mock.reply({ outcome: stage, text: "private" });
    if (stage === "disconnect" || stage === "timeout") mock.reply({ outcome: stage });
    await vi.advanceTimersByTimeAsync(10);
    const next = request();
    controller.abort();
    assert.equal(mock.pending, 1);
    mock.reply({ text: "next" });
    assert.equal((await cancelled.result).stopReason, "aborted");
    assert.deepEqual((await next.result).content, [{ type: "text", text: "next" }]);
    assert.equal(mock.pending, 0);
    assert.equal(vi.getTimerCount(), 0);
  }
  assert.equal(log.filter((event) => event === "model.abort").length, 5);
});

test("Pi executes only the registered no-op and waits for a follow-up reply", async () => {
  const { mock } = setup();
  const tools: AgentTool[] = [];
  const providers: Provider[] = [];
  mock.install({
    registerProvider: (provider: Provider) => providers.push(provider),
    registerTool: (tool: AgentTool) => tools.push(tool),
  } as unknown as ExtensionAPI);
  assert.equal(tools.length, 1);
  assert.equal(Check(tools[0].parameters, { unexpected: true }), false);
  const agent = new Agent({
    initialState: { model: mock.faux.getModel(), tools },
    streamFn: providers[0].streamSimple,
  });
  const run = agent.prompt("test");
  await vi.waitFor(() => assert.equal(mock.pending, 1));
  mock.reply({ outcome: "tool" });
  await vi.waitFor(() => assert.equal(mock.pending, 1));
  mock.reply({ text: "finished" });
  await run;
  const [call, result, final] = agent.state.messages.slice(-3);
  assert.partialDeepStrictEqual(call, {
    role: "assistant",
    stopReason: "toolUse",
    content: [{ type: "toolCall", name: "pi_debug_noop", arguments: {} }],
  });
  assert.partialDeepStrictEqual(result, {
    role: "toolResult",
    isError: false,
    content: [{ type: "text", text: "Mock tool completed." }],
  });
  assert.partialDeepStrictEqual(final, { role: "assistant", content: [{ type: "text", text: "finished" }] });
});
