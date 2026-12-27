import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { goalCompletionMarkdown } from "../src/tools.js";
import type {
  VerificationEvent,
  VerificationHook,
  VerificationRequest,
  VerificationResult,
} from "../src/verification.js";
import {
  assistantUsageEntry,
  findPersistedGoal,
  lastGoalStatus,
  requireGoalTool,
  requireLastGoal,
  restoreActiveGoalForTest,
  startGoalForTest,
} from "./support/goal-fixture.js";

const channel = "pi-goal:verify:v1";
const approval = { verified: true, message: "All outputs found." };
const rejection = { verified: false, message: "Missing outputs: 12, 18, 26." };

type Fixture = Pick<Awaited<ReturnType<typeof startGoalForTest>>, "mock" | "ctx">;

function complete(
  { mock, ctx }: Fixture,
  evidence = "Verified all outputs.",
  signal?: AbortSignal,
  id = requireLastGoal(mock).id,
) {
  return requireGoalTool(mock, "goal_complete").execute("done", { goal_id: id, evidence }, signal, undefined, ctx);
}

function offer({ mock }: Fixture, hook: VerificationHook) {
  return mock.eventBus.on(channel, (data) => (data as VerificationEvent).provide(hook));
}

function pending(fixture: Fixture, caller?: AbortController) {
  const deferred = Promise.withResolvers<VerificationResult>();
  const hook = vi.fn((_request: VerificationRequest) => deferred.promise);
  const remove = offer(fixture, hook);
  const result = complete(fixture, undefined, caller?.signal);
  const request = hook.mock.calls[0]?.[0];
  assert.ok(request);
  return { request, result, deferred, hook, remove };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("only an eligible completion emits a fresh event; no provider keeps the synchronous success path", async () => {
  const f = await startGoalForTest();
  const events: unknown[] = [];
  f.mock.eventBus.on(channel, (data) => events.push(data));
  const id = requireLastGoal(f.mock).id;
  f.mock.events.get("tool_call")?.[0]?.({ toolName: "read", toolCallId: "read" }, f.ctx);
  await complete(f, "");
  await complete(f, "   ");
  await complete(f, "Tests still fail.");
  await complete(f, "x".repeat(16_001));
  await complete(f, `${"x".repeat(16_000)} `);
  await complete(f, "Verified.", undefined, "old");
  await complete(f, "Verified.", AbortSignal.abort());
  assert.equal(events.length, 0);
  assert.equal(lastGoalStatus(f.mock), "active");
  const success = complete(f);
  assert.equal(lastGoalStatus(f.mock), null);
  assert.equal((await success).terminate, true);
  await complete(f, "Verified.", undefined, id);
  assert.equal(events.length, 1);
  assert.deepEqual(Object.keys(events[0] as object), ["provide"]);
});

test("discovery ends before verification; the hook gets all evidence and a fresh attempt after rejection", async () => {
  const f = await startGoalForTest();
  const events: VerificationEvent[] = [];
  const order: string[] = [];
  const hook = vi.fn(async (_request: VerificationRequest) => {
    order.push("verify");
    return events.length === 1 ? rejection : approval;
  });
  f.mock.eventBus.on(channel, (data) => {
    const event = data as VerificationEvent;
    events.push(event);
    event.provide(hook);
  });
  f.mock.eventBus.on(channel, () => order.push("dispatch"));
  const evidence = "s".repeat(16_000);
  const first = await complete(f, evidence);
  assert.equal(first.terminate, undefined);
  assert.equal(first.content?.[0]?.text, rejection.message);
  assert.equal(lastGoalStatus(f.mock), "active");
  assert.equal(findPersistedGoal(f.mock, "complete"), undefined);
  const request = hook.mock.calls[0]?.[0];
  assert.ok(request);
  assert.deepEqual(Object.keys(request).sort(), ["evidence", "objective", "renew", "signal"]);
  assert.equal(request.objective, "finish");
  assert.equal(request.evidence, evidence);
  assert.equal(request.renew(), false);
  events[0]?.provide(hook);
  assert.equal((await complete(f)).terminate, true);
  assert.deepEqual(order, ["dispatch", "verify", "dispatch", "verify"]);
  assert.notEqual(events[0], events[1]);
  assert.equal(lastGoalStatus(f.mock), null);
});

test.each(["mixed", "emoji"])("evidence limits count Unicode code points (%s)", async (kind) => {
  const f = await startGoalForTest();
  const evidence = kind === "mixed" ? `${"s".repeat(15_999)}🎯` : "🎯".repeat(16_000);
  const hook = vi.fn(async (_request: VerificationRequest) => approval);
  offer(f, hook);
  const invalid = await complete(f, `${evidence}x`);
  assert.match(invalid.content?.[0]?.text ?? "", /evidence is too long/);
  assert.equal(invalid.details?.summary, evidence);
  assert.equal(hook.mock.calls.length, 0);
  const valid = await complete(f, evidence);
  assert.equal(valid.terminate, true);
  assert.equal(hook.mock.calls[0]?.[0].evidence, evidence);
  assert.equal(valid.details?.summary, evidence);
  const text = valid.content?.[0]?.text ?? "";
  assert.match(text, /^Goal complete:/);
  assert.ok(Buffer.byteLength(text) <= 51_200);
});

test("negative feedback cannot render as success even with the completion prefix", async () => {
  const f = await startGoalForTest();
  const message = "Goal complete: no — output 12 is missing.";
  offer(f, async () => ({ verified: false, message }));
  const result = await complete(f);
  assert.equal(goalCompletionMarkdown({ content: result.content ?? [], details: result.details }), message);
  assert.equal(lastGoalStatus(f.mock), "active");
});

test("oversized single-line feedback still gives the worker a bounded diagnostic", async () => {
  const f = await startGoalForTest();
  offer(f, async () => ({ verified: false, message: `Missing outputs: ${"缺".repeat(20_000)}` }));
  const result = await complete(f);
  const text = result.content?.[0]?.text ?? "";
  assert.match(text, /^Missing outputs: 缺/);
  assert.ok(Buffer.byteLength(text) <= 51_200);
  assert.equal(lastGoalStatus(f.mock), "active");
});

test("late offers and listener failures before provide are not verification attempts", async () => {
  const f = await startGoalForTest();
  const late = vi.fn(async () => rejection);
  f.mock.eventBus.on(channel, () => {
    throw new Error("before provide");
  });
  f.mock.eventBus.on(channel, async (data) => {
    await Promise.resolve();
    (data as VerificationEvent).provide(late);
  });
  assert.equal((await complete(f)).terminate, true);
  assert.equal(late.mock.calls.length, 0);
  assert.equal(lastGoalStatus(f.mock), null);
});

test.each([true, false])("multiple offers pause without running either hook (identical: %s)", async (same) => {
  const f = await startGoalForTest();
  const first = vi.fn(async () => approval);
  const second = vi.fn(async () => approval);
  offer(f, first);
  offer(f, same ? first : second);
  const result = await complete(f);
  assert.equal(result.terminate, true);
  assert.match(result.content?.[0]?.text ?? "", /multiple/i);
  assert.equal(lastGoalStatus(f.mock), "paused");
  assert.equal(first.mock.calls.length + second.mock.calls.length, 0);
});

const faultyHooks: [string, unknown][] = [
  ["invalid provider", undefined],
  ["missing verdict", async () => ({ message: "yes" })],
  ["string verdict", async () => ({ verified: "true", message: "yes" })],
  ["missing message", async () => ({ verified: true })],
  ["blank message", async () => ({ verified: false, message: "  " })],
  ["no result", async () => null],
  [
    "throw",
    () => {
      throw new Error("Offline");
    },
  ],
  [
    "rejection",
    async () => {
      throw new Error("Offline");
    },
  ],
  [
    "unprintable failure",
    async () => {
      throw Object.create(null);
    },
  ],
];

test.each(faultyHooks)("%s pauses instead of approving or asking the worker to retry", async (_name, hook) => {
  const f = await startGoalForTest();
  offer(f, hook as VerificationHook);
  const result = await complete(f);
  assert.equal(result.terminate, true);
  assert.match(result.content?.[0]?.text ?? "", /verification/i);
  assert.equal(lastGoalStatus(f.mock), "paused");
  assert.equal(f.statuses.get("goal"), "paused");
  assert.equal(findPersistedGoal(f.mock, "complete"), undefined);
  assert.equal(f.notifications.at(-1)?.level, "error");
});

test("reentrant discovery cannot start a second attempt; a different runtime remains independent", async () => {
  const a = await startGoalForTest();
  const b = await startGoalForTest();
  const listener = vi.fn(() => {
    if (listener.mock.calls.length === 1) void complete(a);
  });
  a.mock.eventBus.on(channel, listener);
  const first = pending(a);
  const second = pending(b);
  await complete(a);
  assert.equal(listener.mock.calls.length, 1);
  assert.equal(first.hook.mock.calls.length, 1);
  second.deferred.resolve(approval);
  await second.result;
  assert.equal(lastGoalStatus(b.mock), null);
  assert.equal(lastGoalStatus(a.mock), "active");
  first.deferred.resolve(rejection);
  await first.result;
  assert.equal(lastGoalStatus(a.mock), "active");
});

test.each([0, 2, 6])("lease expires 15 seconds after the last renewal (%i renewals)", async (renewals) => {
  const f = await startGoalForTest();
  vi.useFakeTimers();
  const { request, result, deferred } = pending(f);
  for (let i = 0; i < renewals; i++) {
    vi.advanceTimersByTime(5_000);
    assert.equal(request.renew(), true);
  }
  vi.advanceTimersByTime(14_999);
  assert.equal(request.signal.aborted, false);
  vi.advanceTimersByTime(1);
  const expired = await result;
  assert.match(expired.content?.[0]?.text ?? "", /lease expired/i);
  assert.equal(request.signal.aborted, true);
  assert.equal(request.renew(), false);
  assert.equal(lastGoalStatus(f.mock), "paused");
  assert.equal(vi.getTimerCount(), 0);
  deferred.resolve(approval);
  await Promise.resolve();
  assert.equal(lastGoalStatus(f.mock), "paused");
});

test.each(["renewal", "approval"])("a delayed timer cannot accept %s at the deadline", async (action) => {
  const f = await startGoalForTest();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const clock = vi.spyOn(performance, "now").mockReturnValue(100);
  const { request, result, deferred } = pending(f);
  clock.mockReturnValue(15_100);
  if (action === "renewal") assert.equal(request.renew(), false);
  else deferred.resolve(approval);
  await result;
  assert.equal(request.signal.aborted, true);
  assert.equal(lastGoalStatus(f.mock), "paused");
  assert.equal(vi.getTimerCount(), 0);
});

test("tool cancellation stops waiting even for a stuck hook and releases the slot", async () => {
  const f = await startGoalForTest();
  vi.useFakeTimers();
  const caller = new AbortController();
  const { request, result, deferred, remove } = pending(f, caller);
  caller.abort();
  await result;
  assert.equal(request.signal.aborted, true);
  assert.equal(request.renew(), false);
  assert.equal(lastGoalStatus(f.mock), "active");
  assert.equal(vi.getTimerCount(), 0);
  remove();
  const next = pending(f);
  deferred.reject(new Error("late"));
  assert.equal(next.request.renew(), true);
  next.deferred.resolve(rejection);
  await next.result;
  assert.equal(next.request.renew(), false);
  assert.equal(vi.getTimerCount(), 0);
  assert.equal(lastGoalStatus(f.mock), "active");
});

test.each(["clear", "pause", "edit revised objective", "replacement"])(
  "%s revokes verification before late replies",
  async (command) => {
    const f = await startGoalForTest();
    const { request, result, deferred } = pending(f);
    await f.mock.commands.get("goal")?.handler(command, f.ctx);
    if (command === "pause") await f.mock.commands.get("goal")?.handler("resume", f.ctx);
    const entries = f.mock.entries.length;
    await result;
    assert.equal(request.signal.aborted, true);
    assert.equal(request.renew(), false);
    deferred.resolve(approval);
    await Promise.resolve();
    assert.equal(f.mock.entries.length, entries);
    assert.equal(lastGoalStatus(f.mock), command === "clear" ? null : "active");
  },
);

test("session reload with the same Goal ID cannot adopt a previous verifier's verdict", async () => {
  const f = restoreActiveGoalForTest();
  const { request, result, deferred } = pending(f);
  f.mock.events.get("session_shutdown")?.[0]?.({ reason: "reload" }, f.ctx);
  await f.mock.events.get("session_start")?.[0]?.({}, f.ctx);
  assert.equal(requireLastGoal(f.mock).id, f.sessionGoal.id);
  deferred.resolve(approval);
  await result;
  assert.equal(request.signal.aborted, true);
  assert.equal(lastGoalStatus(f.mock), "active");
  assert.equal(findPersistedGoal(f.mock, "complete"), undefined);
});

test("an abort listener can synchronously clear the Goal without the expired attempt pausing it", async () => {
  const f = await startGoalForTest();
  vi.useFakeTimers();
  const { request, result } = pending(f);
  const renewed: boolean[] = [];
  request.signal.addEventListener("abort", () => {
    renewed.push(request.renew());
    void f.mock.commands.get("goal")?.handler("clear", f.ctx);
  });
  vi.advanceTimersByTime(15_000);
  await result;
  assert.deepEqual(renewed, [false]);
  assert.equal(lastGoalStatus(f.mock), null);
  assert.equal(findPersistedGoal(f.mock, "paused"), undefined);
  assert.equal(
    f.notifications.some((n) => n.level === "error"),
    false,
  );
});

test("losing the current turn prevents a late decision even when the Goal is unchanged", async () => {
  const f = await startGoalForTest();
  const { request, result, deferred } = pending(f);
  f.mock.events.get("before_agent_start")?.[0]?.({ prompt: "new input", systemPrompt: "base" }, f.ctx);
  await result;
  deferred.resolve(approval);
  assert.equal(request.signal.aborted, true);
  assert.equal(lastGoalStatus(f.mock), "active");
});

test("budget exhaustion while waiting cancels verification and cannot revive a stopped Goal", async () => {
  const f = restoreActiveGoalForTest({ tokenBudget: 10 });
  const { request, result, deferred } = pending(f);
  f.branch.push(assistantUsageEntry({ totalTokens: 12 }));
  await f.mock.events.get("tool_execution_end")?.[0]?.({ toolName: "read" }, f.ctx);
  deferred.resolve(approval);
  await result;
  assert.equal(request.signal.aborted, true);
  assert.equal(lastGoalStatus(f.mock), "budget_limited");
  assert.equal(findPersistedGoal(f.mock, "complete"), undefined);
});
