import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { createCaptureState, createControlEntry, finalizeOpenRequest, MAX_CAPTURE_RECORDS } from "./capture-state.js";
import {
  attachProviderResponse,
  createProviderResponseDiagnostic,
  extractProviderRequestDiagnostic,
} from "./provider-request.js";
import { createTiming } from "./timing.js";

function harness() {
  let clock = 0;
  const capture = createCaptureState();
  const handlers = new Map<string, (event: unknown) => unknown>();
  const pi = {
    on: (type: string, handler: (event: unknown) => unknown) => handlers.set(type, handler),
    getAllTools: () => [{ name: "read" }, { name: "bash" }],
  } as unknown as ExtensionAPI;
  const timing = createTiming(
    pi,
    () => clock,
    () => capture,
  );

  function emit(at: number, type: string, fields: object = {}) {
    clock = at;
    const handler = handlers.get(type);
    assert.ok(handler, type);
    assert.equal(handler({ type, ...fields }), undefined, `${type} must not replace or modify the event`);
  }

  // Mirror runtime/index.ts: provider capture runs first, including finalization before a success notification.
  function request(at: number, measureHeaderLatency = true) {
    finalizeOpenRequest(capture);
    const payload = { input: "private-prompt" };
    const record = extractProviderRequestDiagnostic(payload, {
      requestIndex: capture.nextRequestIndex++,
      capturedAt: at,
      sessionId: "private-session",
    });
    capture.openRequest = { record, measureHeaderLatency };
    capture.records.push(record);
    emit(at, "before_provider_request", { payload });
  }

  function response(at: number, status: number) {
    if (capture.openRequest) {
      const { record, measureHeaderLatency } = capture.openRequest;
      attachProviderResponse(record, createProviderResponseDiagnostic(record, status, at, measureHeaderLatency));
      if (status >= 200 && status < 300) finalizeOpenRequest(capture);
    }
    emit(at, "after_provider_response", { status, headers: { authorization: "private-token" } });
  }

  function read(at = clock) {
    clock = at;
    return timing.read();
  }

  return { capture, emit, request, response, read, reset: timing.reset };
}

const text = { assistantMessageEvent: { type: "text_delta", delta: "private-reply" } };

test("orders retries, first nonempty assistant text and completion without retaining content", () => {
  const { emit, request, response, read } = harness();
  emit(100, "agent_start");
  emit(100, "turn_start");
  emit(101, "message_end", { message: { role: "user", content: "private-input" } });
  request(103);
  response(105, 429);
  response(115, 200);
  response(116, 200); // No open request: the already attached response must not be reused.
  emit(117, "message_update");
  emit(118, "message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "private-thought" } });
  emit(119, "message_update", { assistantMessageEvent: { type: "text_delta", delta: "" } });
  emit(120, "message_update", text);
  emit(121, "message_update", text);
  emit(125, "message_end", { message: { role: "assistant", content: "private-reply", stopReason: "stop" } });
  emit(130, "agent_end", { messages: ["private-history"] });
  emit(135, "agent_settled", { aborted: false });

  const { events, performance } = read();
  assert.deepEqual(
    events.recent.map(({ type, sequence, capturedAt, elapsedMs }) => [type, sequence, capturedAt, elapsedMs]),
    [
      ["agent_start", 1, 100, 0],
      ["turn_start", 2, 100, 0],
      ["before_provider_request", 3, 103, 3],
      ["after_provider_response", 4, 105, 5],
      ["after_provider_response", 5, 115, 15],
      ["first_text_delta", 6, 120, 20],
      ["message_end", 7, 125, 25],
      ["agent_end", 8, 130, 30],
      ["agent_settled", 9, 135, 35],
    ],
  );
  assert.deepEqual(
    events.recent.flatMap((e) => (e.type === "after_provider_response" ? [[e.status, e.responseHeaderLatencyMs]] : [])),
    [
      [429, 2],
      [200, 12],
    ],
  );
  assert.deepEqual(performance.latestRequest, {
    requestIndex: 1,
    observedResponseCount: 2,
    lastObservedStatus: 200,
    responseHeaderLatencyMs: 12,
    firstTextMs: 17,
  });
  assert.equal(performance.latestAgentFirstTextMs, 20);
  assert.equal(performance.latestAgentDurationMs, 30);
  assert.doesNotMatch(JSON.stringify(read()), /private-|authorization|"(?:headers|payload|messages)":/u);
});

test("reports the last ended run when the tool is used during the next run", () => {
  const { emit, read } = harness();
  emit(1, "agent_start");
  assert.equal(read().performance.lastCompletedAgentDurationMs, null);
  emit(12, "agent_end");
  emit(20, "agent_start");
  assert.equal(read().performance.latestAgentDurationMs, null);
  assert.equal(read().performance.lastCompletedAgentDurationMs, 11);
  emit(25, "agent_end");
  assert.equal(read().performance.lastCompletedAgentDurationMs, 5);
});

test("keeps status-only retries, missing coverage and cancellation distinct", () => {
  const { capture, emit, request, response, read } = harness();
  emit(10, "agent_start");
  request(12, false);
  response(14, 503);
  response(15, 429);
  finalizeOpenRequest(capture);
  response(15, 429); // A finalized request has no new response, even when the status matches.
  emit(16, "message_end", { message: { role: "assistant", stopReason: "toolUse" } });
  response(17, 429);
  assert.deepEqual(read().performance.latestRequest, {
    requestIndex: 1,
    observedResponseCount: 2,
    lastObservedStatus: 429,
    responseHeaderLatencyMs: null,
    firstTextMs: null,
  });
  assert.equal(read().performance.latestAgentDurationMs, null);

  emit(20, "turn_start");
  request(21);
  emit(25, "message_end", { message: { role: "assistant", stopReason: "aborted", errorMessage: "private-error" } });
  emit(26, "agent_end");
  emit(27, "agent_settled", { aborted: true });
  const { events, performance } = read();
  assert.deepEqual(performance.latestRequest, {
    requestIndex: 2,
    observedResponseCount: 0,
    lastObservedStatus: null,
    responseHeaderLatencyMs: null,
    firstTextMs: null,
  });
  assert.equal(performance.latestAgentFirstTextMs, null);
  assert.equal(performance.latestAgentDurationMs, 16);
  assert.deepEqual(
    events.recent.flatMap((e) => ("aborted" in e ? [e.aborted] : [])),
    [false, true, true],
  );
  assert.doesNotMatch(JSON.stringify(read()), /private-error/u);
});

test("pairs overlapping calls by ID but ranks only Pi's execute durations, including a measured zero", () => {
  const { emit, read } = harness();
  const one = { toolCallId: "private-id-1", toolName: "read" };
  const two = { toolCallId: "private-id-2", toolName: "read", parentToolCallId: "private-parent" };
  const blocked = { toolCallId: "private-id-3", toolName: "private-invented-name" };
  emit(0, "tool_execution_start", { ...one, args: { path: "private-path" } });
  emit(1, "tool_execution_start", two);
  emit(2, "tool_execution_start", blocked);
  assert.equal(read().performance.slowestTool, null);
  emit(30, "tool_execution_end", { ...two, durationMs: 12, isError: true, result: "private-error" });
  emit(40, "tool_execution_end", { ...one, durationMs: 0, isError: false, result: "private-result" });
  emit(50, "tool_execution_end", { ...blocked, isError: true });
  const { events, performance } = read();
  assert.deepEqual(
    events.recent.flatMap((e) => (e.type === "tool_execution_end" ? [[e.startSequence, e.durationMs, e.isError]] : [])),
    [
      [2, 12, true],
      [1, 0, false],
      [3, null, true],
    ],
  );
  assert.equal(performance.endedToolCount, 3);
  assert.equal(performance.measuredToolCount, 2);
  assert.deepEqual(performance.slowestTool, { sequence: 4, toolName: "read", durationMs: 12 });
  assert.doesNotMatch(JSON.stringify(read()), /private-|toolCallId|args|result/u);
});

test("does not pair overlapping duplicate IDs until every conflicting call ends", () => {
  const { emit, read } = harness();
  const tool = { toolCallId: "private-duplicate", toolName: "read" };
  const start = (at: number) => emit(at, "tool_execution_start", tool);
  const end = (at: number) => emit(at, "tool_execution_end", { ...tool, durationMs: 1 });
  start(1);
  start(2);
  start(3);
  end(4);
  end(5);
  start(6);
  end(7);
  end(8);
  start(9);
  end(10);
  const { events, performance } = read();
  assert.deepEqual(
    events.recent.flatMap((event) =>
      event.type === "tool_execution_end" ? [[event.startSequence, event.durationMs]] : [],
    ),
    [
      [null, null],
      [null, null],
      [null, null],
      [null, null],
      [9, 1],
    ],
  );
  assert.equal(performance.measuredToolCount, 1);
  assert.doesNotMatch(JSON.stringify(events), /private-duplicate/);
});

test("does not reuse pruned starts to pair a still outstanding call", () => {
  const { emit, capture, read } = harness();
  createControlEntry(capture, "configure", 0, { maxRecords: 2, maxAgeMinutes: 1 });
  const start = (at: number, toolCallId: string) => emit(at, "tool_execution_start", { toolCallId, toolName: "read" });
  const end = (at: number, toolCallId: string) =>
    emit(at, "tool_execution_end", { toolCallId, toolName: "read", durationMs: 1 });
  for (const [i, id] of ["x", "x", "y", "z", "x"].entries()) start(i, id);
  end(5, "x");
  assert.equal(read().performance.measuredToolCount, 0);
  end(6, "x");
  end(7, "x");
  start(8, "x");
  end(9, "x");
  assert.equal(read().performance.measuredToolCount, 1);
  read(61_000);
  start(61_001, "y");
  end(61_002, "y");
  assert.equal(read().performance.measuredToolCount, 0);
});

test("stops pairing for the turn if outstanding call IDs exceed the hard limit", () => {
  const { emit, read } = harness();
  for (let i = 0; i < MAX_CAPTURE_RECORDS; i++) {
    emit(i, "tool_execution_start", { toolCallId: `id-${i}`, toolName: "read" });
  }
  const id = { toolCallId: "private-overflow", toolName: "read" };
  const at = MAX_CAPTURE_RECORDS;
  emit(at, "tool_execution_start", id);
  emit(at + 1, "tool_execution_end", { ...id, durationMs: 8 });
  assert.equal(read().performance.measuredToolCount, 0);
  emit(at + 2, "turn_start");
  emit(at + 3, "tool_execution_start", id);
  emit(at + 4, "tool_execution_end", { ...id, durationMs: 1 });
  assert.equal(read().performance.slowestTool?.durationMs, 1);
  assert.doesNotMatch(JSON.stringify(read()), /private-overflow/);
});

test("omits durations for ambiguous, malformed and oversized call metadata", () => {
  const { emit, read } = harness();
  const tool = { toolCallId: "private-duplicate", toolName: "read" };
  emit(0, "tool_execution_start", tool);
  emit(1, "tool_execution_start", tool);
  emit(2, "tool_execution_end", { ...tool, durationMs: 1 });
  const oversized = { toolCallId: "x".repeat(1000), toolName: "bash" };
  emit(3, "tool_execution_start", oversized);
  emit(4, "tool_execution_end", { ...oversized, durationMs: 1 });
  emit(5, "tool_execution_start", tool);
  emit(6, "tool_execution_end", { ...tool, durationMs: Number.NaN });
  emit(7, "tool_execution_start");
  emit(8, "tool_execution_end");
  assert.equal(read().performance.endedToolCount, 4);
  assert.equal(read().performance.measuredToolCount, 0);
  assert.doesNotMatch(JSON.stringify(read()), /private-|x{50}/u);
});

test("resets open spans and ignores disabled hooks, late responses and unpaired tool ends", () => {
  const { capture, emit, request, response, reset, read } = harness();
  const tool = { toolCallId: "private-call", toolName: "read" };
  emit(1, "agent_start");
  request(2);
  response(3, 429);
  emit(4, "tool_execution_start", tool);
  createControlEntry(capture, "disable", 5);
  reset();
  emit(6, "agent_start");
  emit(7, "before_provider_request");
  response(8, 429);
  emit(9, "message_update", text);
  emit(10, "tool_execution_start", tool);
  emit(11, "message_end", { message: { role: "assistant" } });
  emit(12, "agent_end");
  createControlEntry(capture, "enable", 13);
  response(14, 429);
  emit(15, "message_update", text);
  assert.deepEqual(read().events.recent, []);
  emit(16, "tool_execution_end", { ...tool, durationMs: 9 });
  assert.equal(read().performance.slowestTool, null);

  request(17);
  emit(18, "tool_execution_start", tool);
  reset(); // Clear or branch replacement, even if the branch has older persisted provider diagnostics.
  response(19, 200);
  emit(20, "message_update", text);
  assert.deepEqual(read().events, { recent: [], limit: 64, omittedCount: 0 });
  emit(21, "tool_execution_end", { ...tool, durationMs: 3 });
  assert.equal(read().performance.slowestTool, null);
  assert.equal(read().performance.latestRequest, null);
});

test("bounds and ages out retained events, performance evidence and pending calls", () => {
  const { capture, emit, read } = harness();
  for (let at = 1; at <= 80; at++) emit(at, "tool_execution_start", { toolCallId: `id-${at}`, toolName: "bash" });
  assert.equal(read().events.recent.length, 64);
  assert.equal(read().events.omittedCount, 16);
  emit(81, "tool_execution_end", { toolCallId: "id-1", toolName: "bash", durationMs: 80 });
  assert.equal(read().performance.measuredToolCount, 0);
  createControlEntry(capture, "configure", 82, { maxRecords: 3, maxAgeMinutes: 1 });
  const { events } = read(82);
  assert.deepEqual(
    events.recent.map((e) => e.sequence),
    [79, 80, 81],
  );
  assert.equal(events.omittedCount, 78);
  emit(83, "tool_execution_end", { toolCallId: "id-80", toolName: "bash", durationMs: 2 });
  assert.equal(read().performance.slowestTool?.durationMs, 2);
  assert.equal(read(60_083).events.recent.length, 1);
  assert.deepEqual(read(60_084).events, { limit: 3, omittedCount: 82, recent: [] });
  assert.equal(read().performance.slowestTool, null);
});

test("does not turn a reversed clock or missing payload hook into an inferred duration", () => {
  const { emit, request, response, read } = harness();
  emit(10, "agent_start");
  request(15);
  response(12, 200);
  emit(16, "message_update", text);
  emit(20, "agent_end");
  const { performance, events } = read();
  assert.equal(performance.latestRequest?.responseHeaderLatencyMs, null);
  assert.equal(performance.latestRequest?.firstTextMs, null);
  assert.equal(performance.latestAgentDurationMs, null);
  assert.equal(events.recent.at(-1)?.elapsedMs, null);
  emit(25, "agent_start");
  emit(25, "message_update", text);
  emit(26, "agent_end");
  assert.equal(read().performance.latestAgentFirstTextMs, 0);
  assert.equal(read().performance.latestAgentDurationMs, 1);
  assert.equal(read().performance.latestRequest?.firstTextMs, null);
});
