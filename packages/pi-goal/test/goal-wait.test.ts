import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { createGoal, GoalRuntime } from "../src/runtime.js";
import { registerGoalTools } from "../src/tools.js";
import { MAX_GOAL_WAIT_DELAY_MS, MIN_GOAL_WAIT_DELAY_MS } from "../src/wait.js";
import {
  continuationMessages,
  goalPromptCount,
  lastGoal,
  requireGoalTool,
  requireLastGoal,
  restoreActiveGoalForTest,
  restoreStoredGoalForTest,
  settingsPath,
  startGoalForTest,
  WAIT_DEADLINE_OFF_SETTINGS_PATH,
} from "./support/goal-fixture.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-10T00:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

test("goal_wait keeps an active goal quiet across agent_end and repeated settlement when Off", async () => {
  const waiting = await startGoalForTest({}, "finish", WAIT_DEADLINE_OFF_SETTINGS_PATH);
  const goal = requireLastGoal(waiting.mock);
  const waitTool = requireGoalTool(waiting.mock, "goal_wait");

  const result = await waitTool.execute(
    "wait-1",
    { goal_id: goal.id, reason: "Waiting for the review monitor" },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );

  assert.equal(result.terminate, true);
  assert.match(result.content?.[0]?.text ?? "", /goal waiting/i);
  assert.equal(lastGoal(waiting.mock)?.status, "active");
  assert.deepEqual((lastGoal(waiting.mock) as { waiting?: unknown } | null)?.waiting, {
    reason: "Waiting for the review monitor",
  });
  assert.equal(waiting.statuses.get("goal"), "waiting");

  const ownedKickoff = waiting.mock.sentUserMessages[0]?.text ?? "";
  waiting.mock.events.get("input")?.[0]?.(
    { source: "extension", text: ownedKickoff, streamingBehavior: "followUp" },
    waiting.ctx,
  );
  assert.deepEqual((lastGoal(waiting.mock) as { waiting?: unknown } | null)?.waiting, {
    reason: "Waiting for the review monitor",
  });

  await waiting.mock.events.get("agent_end")?.[0]?.(
    {
      messages: [
        {
          role: "assistant",
          stopReason: "toolUse",
          content: [{ type: "toolCall", name: "goal_wait", arguments: {} }],
        },
      ],
    },
    waiting.ctx,
  );
  await waiting.mock.events.get("agent_settled")?.[0]?.({}, waiting.ctx);
  await waiting.mock.events.get("agent_settled")?.[0]?.({}, waiting.ctx);

  assert.equal(goalPromptCount(waiting.mock), 1);
  assert.deepEqual((lastGoal(waiting.mock) as { waiting?: unknown } | null)?.waiting, {
    reason: "Waiting for the review monitor",
  });
});

test("an external message quoting an owned prompt still wakes the goal and supersedes that prompt", async () => {
  const waiting = await startGoalForTest();
  const goal = requireLastGoal(waiting.mock);
  await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-quoted",
    { goal_id: goal.id, reason: "Waiting for quoted output" },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );
  const ownedKickoff = waiting.mock.sentUserMessages[0]?.text ?? "";
  waiting.mock.events.get("input")?.[0]?.(
    { source: "extension", text: ownedKickoff, streamingBehavior: "followUp" },
    waiting.ctx,
  );
  assert.ok(requireLastGoal(waiting.mock).waiting);
  const externalMessage = `${ownedKickoff}\n\nExternal monitor result: approved`;

  waiting.mock.events.get("input")?.[0]?.(
    { source: "extension", text: externalMessage, streamingBehavior: "followUp" },
    waiting.ctx,
  );
  assert.equal(requireLastGoal(waiting.mock).waiting, undefined);
  const startResult = waiting.mock.events.get("before_agent_start")?.[0]?.(
    { prompt: externalMessage, systemPrompt: "base" },
    waiting.ctx,
  ) as { message?: { customType?: string } } | undefined;
  assert.equal(startResult?.message?.customType, "goal-contract");
  assert.deepEqual(
    waiting.mock.events.get("input")?.[0]?.(
      { source: "extension", text: ownedKickoff, streamingBehavior: "followUp" },
      waiting.ctx,
    ),
    { action: "handled" },
  );
});

test("a custom follow-up quoting an owned prompt wakes without an input event", async () => {
  const waiting = await startGoalForTest();
  const goal = requireLastGoal(waiting.mock);
  await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-custom-quoted",
    { goal_id: goal.id, reason: "Waiting for custom quoted output" },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );
  const ownedKickoff = waiting.mock.sentUserMessages[0]?.text ?? "";
  const customPrompt = `${ownedKickoff}\n\nCustom monitor result: approved`;

  const startResult = waiting.mock.events.get("before_agent_start")?.[0]?.(
    { prompt: customPrompt, systemPrompt: "base" },
    waiting.ctx,
  ) as { message?: { customType?: string } } | undefined;
  assert.equal(requireLastGoal(waiting.mock).waiting, undefined);
  assert.equal(startResult?.message?.customType, "goal-contract");
  assert.deepEqual(
    waiting.mock.events.get("input")?.[0]?.(
      { source: "extension", text: ownedKickoff, streamingBehavior: "followUp" },
      waiting.ctx,
    ),
    { action: "handled" },
  );
});

test("manual compaction preserves a deadline-free wait without scheduling continuation", async () => {
  const waiting = await startGoalForTest({}, "finish", WAIT_DEADLINE_OFF_SETTINGS_PATH);
  const goal = requireLastGoal(waiting.mock);
  await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-compact",
    { goal_id: goal.id, reason: "Waiting across compaction" },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );

  await waiting.mock.events.get("session_before_compact")?.[0]?.({}, waiting.ctx);
  await waiting.mock.events.get("session_compact")?.[0]?.({ reason: "manual", willRetry: false }, waiting.ctx);
  await vi.runOnlyPendingTimersAsync();
  await waiting.mock.events.get("agent_settled")?.[0]?.({}, waiting.ctx);

  assert.equal(goalPromptCount(waiting.mock), 1);
  assert.equal(requireLastGoal(waiting.mock).waiting?.reason, "Waiting across compaction");
});

test("non-goal extension input wakes a waiting goal and restores normal continuation", async () => {
  const waiting = await startGoalForTest();
  const goal = requireLastGoal(waiting.mock);
  await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-2",
    { goal_id: goal.id, reason: "Waiting for CI" },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );
  await waiting.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "toolUse" }] },
    waiting.ctx,
  );
  await waiting.mock.events.get("agent_settled")?.[0]?.({}, waiting.ctx);
  assert.equal(goalPromptCount(waiting.mock), 1);

  waiting.mock.events.get("input")?.[0]?.(
    {
      source: "extension",
      text: "CI completed",
      streamingBehavior: "followUp",
    },
    waiting.ctx,
  );
  assert.equal((lastGoal(waiting.mock) as { waiting?: unknown } | null)?.waiting, undefined);

  waiting.mock.events.get("before_agent_start")?.[0]?.({ prompt: "CI completed", systemPrompt: "base" }, waiting.ctx);
  await waiting.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    waiting.ctx,
  );
  await waiting.mock.events.get("agent_settled")?.[0]?.({}, waiting.ctx);

  assert.equal(waiting.mock.sentUserMessages.length, 1);
  const continuations = continuationMessages(waiting.mock);
  assert.equal(continuations.length, 1);
  assert.match(continuations[0]?.content ?? "", /automatic continuation/i);
});

test("RPC input and custom follow-up boundaries wake waiting goals", async () => {
  const rpc = await startGoalForTest();
  const rpcGoal = requireLastGoal(rpc.mock);
  await requireGoalTool(rpc.mock, "goal_wait").execute(
    "wait-rpc",
    { goal_id: rpcGoal.id, reason: "Waiting for RPC" },
    new AbortController().signal,
    () => undefined,
    rpc.ctx,
  );
  rpc.mock.events.get("input")?.[0]?.({ source: "rpc", text: "RPC wake" }, rpc.ctx);
  assert.equal(requireLastGoal(rpc.mock).waiting, undefined);

  const custom = await startGoalForTest();
  const customGoal = requireLastGoal(custom.mock);
  await requireGoalTool(custom.mock, "goal_wait").execute(
    "wait-custom",
    { goal_id: customGoal.id, reason: "Waiting for custom follow-up" },
    new AbortController().signal,
    () => undefined,
    custom.ctx,
  );
  custom.mock.events.get("before_agent_start")?.[0]?.({ prompt: "custom wake", systemPrompt: "base" }, custom.ctx);
  custom.mock.events.get("message_start")?.[0]?.({ message: { role: "custom", content: "custom wake" } }, custom.ctx);
  assert.equal(requireLastGoal(custom.mock).waiting, undefined);
});

test("user resume clears waiting without rotating the goal or resetting safety", async () => {
  const waiting = restoreActiveGoalForTest({ automaticModelTurns: 4, toolFreeRepeatCount: 2 });
  const goal = requireLastGoal(waiting.mock);
  assert.equal(goal.automaticModelTurns, 4);
  assert.equal(goal.toolFreeRepeatCount, 2);
  assert.equal(goalPromptCount(waiting.mock), 0);
  await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-resume",
    { goal_id: goal.id, reason: "Waiting for approval" },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );

  await waiting.mock.commands.get("goal")?.handler("status", waiting.ctx);
  assert.ok((lastGoal(waiting.mock) as { waiting?: unknown } | null)?.waiting);
  assert.equal(requireLastGoal(waiting.mock).automaticModelTurns, 4);
  assert.equal(requireLastGoal(waiting.mock).toolFreeRepeatCount, 2);
  assert.equal(vi.getTimerCount(), 1);
  await waiting.mock.commands.get("goal")?.handler("resume", waiting.ctx);
  assert.equal(vi.getTimerCount(), 0);

  const resumed = requireLastGoal(waiting.mock);
  assert.equal(resumed.id, goal.id);
  assert.equal(resumed.waiting, undefined);
  assert.equal(resumed.automaticModelTurns, 4);
  assert.equal(resumed.toolFreeRepeatCount, 2);
  assert.equal(waiting.mock.sentUserMessages.length, 1);
  const resumePrompt = waiting.mock.sentUserMessages.at(-1)?.text ?? "";
  assert.match(resumePrompt, /resumed.*waiting/is);
  assert.doesNotMatch(resumePrompt, /\/goal\b/u);
  await vi.advanceTimersByTimeAsync(300_000);
  assert.equal(goalPromptCount(waiting.mock), 1);
});

test("goal_wait validates stale ownership, reason, deadline, and duplicate waits", async () => {
  const waiting = await startGoalForTest();
  const goal = requireLastGoal(waiting.mock);
  const tool = requireGoalTool(waiting.mock, "goal_wait");
  for (const [params, rejection] of [
    [{ goal_id: "stale", reason: "Wait" }, /goal_id does not match/i],
    [{ goal_id: goal.id, reason: "   " }, /reason is empty/i],
    [{ goal_id: goal.id, reason: "x".repeat(1_001) }, /reason is too long/i],
    [{ goal_id: goal.id, reason: "Wait", resume_after_ms: -1 }, /whole number/i],
    [{ goal_id: goal.id, reason: "Wait", resume_after_ms: 0 }, /whole number/i],
    [{ goal_id: goal.id, reason: "Wait", resume_after_ms: 1.5 }, /whole number/i],
    [{ goal_id: goal.id, reason: "Wait", resume_after_ms: 2_147_483_648 }, /whole number/i],
    [{ goal_id: goal.id, reason: "Wait", resume_after_ms: "600000" }, /whole number/i],
    [{ goal_id: goal.id, reason: "Wait", resume_after_ms: null }, /whole number/i],
  ] as const) {
    const result = await tool.execute(
      "invalid-wait",
      params,
      new AbortController().signal,
      () => undefined,
      waiting.ctx,
    );
    assert.match(result.content?.[0]?.text ?? "", rejection);
    assert.equal((lastGoal(waiting.mock) as { waiting?: unknown } | null)?.waiting, undefined);
    assert.equal(vi.getTimerCount(), 0);
  }

  await tool.execute(
    "valid-wait",
    { goal_id: goal.id, reason: "First wait" },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );
  const duplicate = await tool.execute(
    "duplicate-wait",
    { goal_id: goal.id, reason: "Second wait" },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );
  assert.match(duplicate.content?.[0]?.text ?? "", /already waiting/i);
  assert.equal(requireLastGoal(waiting.mock).waiting?.reason, "First wait");
});

test("goal_wait clamps sub-ten-second deadlines and reports the effective delay", async () => {
  for (const requestedMs of [1, MIN_GOAL_WAIT_DELAY_MS - 1]) {
    const waiting = await startGoalForTest();
    const goal = requireLastGoal(waiting.mock);
    const result = await requireGoalTool(waiting.mock, "goal_wait").execute(
      `wait-clamped-${requestedMs}`,
      {
        goal_id: goal.id,
        reason: "Waiting without busy polling",
        resume_after_ms: requestedMs,
      },
      new AbortController().signal,
      () => undefined,
      waiting.ctx,
    );

    assert.deepEqual(result.details, {
      goal: goal.text,
      goal_id: goal.id,
      reason: "Waiting without busy polling",
      requested_resume_after_ms: requestedMs,
      resume_after_ms: MIN_GOAL_WAIT_DELAY_MS,
      resume_at: Date.now() + MIN_GOAL_WAIT_DELAY_MS,
    });
    assert.match(
      result.content?.[0]?.text ?? "",
      new RegExp(`requested.*${requestedMs}.*clamped.*${MIN_GOAL_WAIT_DELAY_MS}`, "is"),
    );
    assert.equal(requireLastGoal(waiting.mock).waiting?.resumeAt, Date.now() + MIN_GOAL_WAIT_DELAY_MS);

    await vi.advanceTimersByTimeAsync(MIN_GOAL_WAIT_DELAY_MS - 1);
    assert.equal(goalPromptCount(waiting.mock), 1);
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(continuationMessages(waiting.mock).length, 1);
    assert.equal(requireLastGoal(waiting.mock).waiting, undefined);
    await vi.runOnlyPendingTimersAsync();
    assert.equal(goalPromptCount(waiting.mock), 2);
  }
});

test("goal_wait preserves valid effective deadlines and deadline-free waits", async () => {
  for (const resumeAfterMs of [10_000, 10_001, MAX_GOAL_WAIT_DELAY_MS, undefined] as const) {
    const waiting = await startGoalForTest({}, "finish", WAIT_DEADLINE_OFF_SETTINGS_PATH);
    const goal = requireLastGoal(waiting.mock);
    const result = await requireGoalTool(waiting.mock, "goal_wait").execute(
      `wait-${resumeAfterMs ?? "indefinite"}`,
      {
        goal_id: goal.id,
        reason: "Waiting at a safe interval",
        ...(resumeAfterMs === undefined ? {} : { resume_after_ms: resumeAfterMs }),
      },
      new AbortController().signal,
      () => undefined,
      waiting.ctx,
    );
    const details = result.details as {
      requested_resume_after_ms?: number;
      resume_after_ms?: number;
      resume_at?: number;
    };

    assert.equal(details.requested_resume_after_ms, undefined);
    assert.equal(details.resume_after_ms, resumeAfterMs);
    assert.equal(details.resume_at, resumeAfterMs === undefined ? undefined : Date.now() + resumeAfterMs);
    assert.equal(requireLastGoal(waiting.mock).waiting?.resumeAt, details.resume_at);
    assert.doesNotMatch(result.content?.[0]?.text ?? "", /clamped/i);
    assert.equal(vi.getTimerCount(), resumeAfterMs === undefined ? 0 : 1);
    await waiting.mock.events.get("session_shutdown")?.[0]?.({}, waiting.ctx);
  }
});

test.each([undefined, 20_000])("custom default applies unless an explicit delay (%s) overrides it", async (delay) => {
  const customSettings = settingsPath("wait-custom-default.json");
  writeFileSync(customSettings, '{"defaultWaitDelayMs":600000}\n');
  const waiting = await startGoalForTest({}, "finish", customSettings);
  const goal = requireLastGoal(waiting.mock);
  const result = await requireGoalTool(waiting.mock, "goal_wait").execute(
    "custom-default",
    { goal_id: goal.id, reason: "Wait for review", ...(delay === undefined ? {} : { resume_after_ms: delay }) },
    undefined,
    undefined,
    waiting.ctx,
  );

  const effectiveMs = delay ?? 600_000;
  assert.equal(result.details?.resume_after_ms, effectiveMs);
  assert.equal(result.details?.resume_at, Date.now() + effectiveMs);
  assert.equal(requireLastGoal(waiting.mock).waiting?.resumeAt, result.details.resume_at);
  const text = result.content?.[0]?.text ?? "";
  if (delay === undefined) assert.match(text, /configured default wait deadline: 600000 ms/i);
  else assert.doesNotMatch(text, /configured default/i);

  await vi.advanceTimersByTimeAsync(effectiveMs - 1);
  assert.equal(goalPromptCount(waiting.mock), 1);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(continuationMessages(waiting.mock).length, 1);
  assert.equal(waiting.mock.sentUserMessages.length, 1);
});

test("external input cancels the default deadline without a stale continuation", async () => {
  const waiting = await startGoalForTest();
  const goal = requireLastGoal(waiting.mock);
  await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-default-external-wake",
    { goal_id: goal.id, reason: "Waiting for an external wake" },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );

  assert.equal(vi.getTimerCount(), 1);
  await vi.advanceTimersByTimeAsync(150_000);
  waiting.mock.events.get("input")?.[0]?.(
    { source: "extension", text: "external wake", streamingBehavior: "followUp" },
    waiting.ctx,
  );
  assert.equal(requireLastGoal(waiting.mock).waiting, undefined);
  assert.equal(vi.getTimerCount(), 0);
  await vi.advanceTimersByTimeAsync(300_000);
  assert.equal(goalPromptCount(waiting.mock), 1);
});

test("clamp output sanitizes terminal controls and remains bounded", async () => {
  const waiting = await startGoalForTest();
  const goal = requireLastGoal(waiting.mock);
  const result = await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-clamped-output",
    {
      goal_id: goal.id,
      reason: `Waiting ${"\u001b]0;unsafe\u0007"}${"x".repeat(900)}`,
      resume_after_ms: 1,
    },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );
  const text = result.content?.[0]?.text ?? "";

  assert.equal(text.includes("\u001b"), false);
  assert.equal(text.includes("\u0007"), false);
  assert.ok(Buffer.byteLength(text, "utf8") <= 50 * 1024);
  assert.match(text, /clamped to 10000/i);
});

test("restoring a persisted short absolute deadline does not extend it to the new floor", async () => {
  const stored = createGoal("restore legacy short wait", undefined, 0);
  stored.waiting = {
    reason: "Legacy short deadline",
    resumeAt: Date.now() + 100,
  };
  stored.activeStartedAt = undefined;
  const restored = restoreStoredGoalForTest(stored);

  await vi.advanceTimersByTimeAsync(99);
  assert.equal(goalPromptCount(restored.mock), 0);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(continuationMessages(restored.mock).length, 1);
  assert.equal(restored.mock.sentUserMessages.length, 0);
  assert.equal(requireLastGoal(restored.mock).waiting, undefined);
});

test("goal_wait uses a five-minute deadline by default and wakes exactly once", async () => {
  const waiting = await startGoalForTest();
  const goal = requireLastGoal(waiting.mock);
  const result = await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-3",
    {
      goal_id: goal.id,
      reason: "Waiting for a bounded monitor",
    },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );
  await waiting.mock.commands.get("goal")?.handler("status", waiting.ctx);
  assert.match(waiting.notifications.at(-1)?.message ?? "", /Status: waiting/i);
  assert.match(waiting.notifications.at(-1)?.message ?? "", /Waiting: Waiting for a bounded monitor/i);
  assert.match(waiting.notifications.at(-1)?.message ?? "", /Resume deadline: 2026-08-10T00:05:00.000Z/i);
  assert.equal(result.details?.resume_after_ms, 300_000);
  assert.equal(result.details?.resume_at, Date.now() + 300_000);
  assert.match(result.content?.[0]?.text ?? "", /configured default wait deadline: 300000 ms/i);
  await waiting.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "toolUse" }] },
    waiting.ctx,
  );
  await waiting.mock.events.get("agent_settled")?.[0]?.({}, waiting.ctx);
  assert.equal(goalPromptCount(waiting.mock), 1);

  await vi.advanceTimersByTimeAsync(299_999);
  assert.equal(goalPromptCount(waiting.mock), 1);
  await vi.advanceTimersByTimeAsync(1);
  const continuations = continuationMessages(waiting.mock);
  assert.equal(continuations.length, 1);
  const [wake] = continuations;
  assert.ok(wake);
  assert.equal(wake.display, false);
  assert.equal(wake.details.goalId, goal.id);
  assert.equal(wake.details.iteration, requireLastGoal(waiting.mock).iteration);
  assert.ok(wake.details.marker);
  assert.ok(wake.content.includes(wake.details.marker));
  assert.deepEqual(waiting.mock.sentMessages.find(({ message }) => message === wake)?.options, {
    triggerTurn: true,
    deliverAs: "followUp",
  });
  assert.equal((lastGoal(waiting.mock) as { waiting?: unknown } | null)?.waiting, undefined);

  await waiting.mock.events.get("agent_settled")?.[0]?.({}, waiting.ctx);
  await vi.runOnlyPendingTimersAsync();
  assert.equal(goalPromptCount(waiting.mock), 2);
});

test("a wait published synchronously during deadline wake keeps its own timer and status", async () => {
  const mock = createMockPi({ activeTools: ["goal_complete", "goal_blocked"] });
  const state = new GoalRuntime(mock.pi);
  const context = createMockContext();
  const ctx = context.ctx as ExtensionContext;
  assert.ok(state.acquireWorkflow(ctx.sessionManager));
  const goal = createGoal("finish", undefined, 0);
  state.activeGoal = goal;

  const firstDeadline = Date.now() + MIN_GOAL_WAIT_DELAY_MS;
  const nextWait = { reason: "A listener requested a new wait", resumeAt: firstDeadline + MIN_GOAL_WAIT_DELAY_MS };
  assert.ok(state.enterGoalWait(ctx, goal.id, { reason: "Original wait", resumeAt: firstDeadline }));
  state.setGoalStateSink(() => {
    state.setGoalStateSink(undefined);
    state.enterGoalWait(ctx, goal.id, nextWait);
  });

  await vi.advanceTimersByTimeAsync(MIN_GOAL_WAIT_DELAY_MS);
  assert.deepEqual(requireLastGoal(mock).waiting, nextWait);
  assert.equal(context.statuses.get("goal"), "waiting");
  assert.equal(goalPromptCount(mock), 0);
  assert.equal(vi.getTimerCount(), 1);

  await vi.advanceTimersByTimeAsync(MIN_GOAL_WAIT_DELAY_MS);
  assert.equal(requireLastGoal(mock).waiting, undefined);
  assert.equal(continuationMessages(mock).length, 1);
  assert.equal(mock.sentUserMessages.length, 0);
  assert.equal(vi.getTimerCount(), 0);
});

function failDeadlineDelivery(mock: ReturnType<typeof createMockPi>) {
  const sendMessage = mock.rawPi.sendMessage.bind(mock.rawPi);
  const fail = vi.fn(() => {
    throw new Error("deadline delivery failed");
  });
  mock.rawPi.sendMessage = (message, options) => {
    if ((message as { customType?: string }).customType === "pi-goal-continuation") fail();
    sendMessage(message, options);
  };
  return { fail, sendMessage };
}

test("a failed deadline delivery restores waiting and retries exactly once", async () => {
  const waiting = await startGoalForTest();
  const goal = requireLastGoal(waiting.mock);
  await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-retry",
    {
      goal_id: goal.id,
      reason: "Waiting for retry",
      resume_after_ms: MIN_GOAL_WAIT_DELAY_MS,
    },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );
  const { fail, sendMessage } = failDeadlineDelivery(waiting.mock);

  await vi.advanceTimersByTimeAsync(MIN_GOAL_WAIT_DELAY_MS);
  assert.equal(fail.mock.calls.length, 1);
  assert.equal(goalPromptCount(waiting.mock), 1);
  assert.equal(requireLastGoal(waiting.mock).waiting?.reason, "Waiting for retry");
  assert.equal(requireLastGoal(waiting.mock).activeStartedAt, undefined);

  waiting.mock.rawPi.sendMessage = sendMessage;
  await vi.advanceTimersByTimeAsync(999);
  assert.equal(goalPromptCount(waiting.mock), 1);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(continuationMessages(waiting.mock).length, 1);
  assert.equal(requireLastGoal(waiting.mock).waiting, undefined);
  await vi.runOnlyPendingTimersAsync();
  assert.equal(goalPromptCount(waiting.mock), 2);
});

test("two failed deadline deliveries leave a visible wait without retry looping", async () => {
  const waiting = await startGoalForTest();
  const goal = requireLastGoal(waiting.mock);
  await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-retry-exhausted",
    {
      goal_id: goal.id,
      reason: "Waiting after retry failure",
      resume_after_ms: MIN_GOAL_WAIT_DELAY_MS,
    },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );
  const { fail } = failDeadlineDelivery(waiting.mock);

  await vi.advanceTimersByTimeAsync(MIN_GOAL_WAIT_DELAY_MS + 1_000);
  assert.equal(fail.mock.calls.length, 2);
  assert.equal(goalPromptCount(waiting.mock), 1);
  assert.equal(requireLastGoal(waiting.mock).waiting?.reason, "Waiting after retry failure");
  await vi.advanceTimersByTimeAsync(10_000);
  await waiting.mock.events.get("agent_settled")?.[0]?.({}, waiting.ctx);
  assert.equal(fail.mock.calls.length, 2);
  assert.equal(goalPromptCount(waiting.mock), 1);
  assert.ok(requireLastGoal(waiting.mock).waiting);
});

test.each(["busy", "pending"])("the default deadline waits for settlement while %s", async (gate) => {
  let gated = true;
  const waiting = await startGoalForTest({
    isIdle: () => gate !== "busy" || !gated,
    hasPendingMessages: () => gate === "pending" && gated,
  });
  const goal = requireLastGoal(waiting.mock);
  await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-gated",
    { goal_id: goal.id, reason: "Waiting for settlement" },
    undefined,
    undefined,
    waiting.ctx,
  );
  await vi.advanceTimersByTimeAsync(300_000);
  await waiting.mock.events.get("agent_settled")?.[0]?.({}, waiting.ctx);
  assert.equal(goalPromptCount(waiting.mock), 1);
  assert.ok(requireLastGoal(waiting.mock).waiting);

  gated = false;
  await waiting.mock.events.get("agent_settled")?.[0]?.({}, waiting.ctx);
  assert.equal(continuationMessages(waiting.mock).length, 1);
  assert.equal(requireLastGoal(waiting.mock).waiting, undefined);
  await waiting.mock.events.get("agent_settled")?.[0]?.({}, waiting.ctx);
  await vi.runOnlyPendingTimersAsync();
  assert.equal(goalPromptCount(waiting.mock), 2);
});

test.each(["automatic-work limit", "token budget"])("the default deadline respects the %s", async (limit) => {
  const mock = createMockPi({ activeTools: ["read", "goal_complete", "goal_blocked", "goal_wait"] });
  const state = new GoalRuntime(mock.pi);
  const ctx = createMockContext().ctx as ExtensionContext;
  registerGoalTools(mock.pi, state);
  assert.ok(state.acquireWorkflow(ctx.sessionManager));
  state.activeGoal = createGoal("finish", 10, 0);
  const result = await requireGoalTool(mock, "goal_wait").execute(
    "wait-before-limit",
    { goal_id: state.activeGoal.id, reason: "Waiting before safety check" },
    undefined,
    undefined,
    ctx,
  );
  assert.ok(result.terminate);
  assert.ok(state.activeGoal?.waiting);
  if (limit === "token budget") state.activeGoal.tokensUsed = 10;
  else state.activeGoal.automaticModelTurns = 25;

  await vi.advanceTimersByTimeAsync(300_000);
  assert.equal(goalPromptCount(mock), 0);
  assert.equal(requireLastGoal(mock).status, limit === "token budget" ? "budget_limited" : "paused");
  assert.equal(requireLastGoal(mock).waiting, undefined);
});

test("shutdown cancels a waiting deadline without discarding persisted waiting state", async () => {
  const waiting = await startGoalForTest();
  const goal = requireLastGoal(waiting.mock);
  await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-shutdown",
    {
      goal_id: goal.id,
      reason: "Waiting through reload",
      resume_after_ms: MIN_GOAL_WAIT_DELAY_MS,
    },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );
  await waiting.mock.events.get("session_shutdown")?.[0]?.({}, waiting.ctx);
  await vi.advanceTimersByTimeAsync(MIN_GOAL_WAIT_DELAY_MS);

  assert.equal(goalPromptCount(waiting.mock), 1);
  assert.equal(lastGoal(waiting.mock)?.waiting?.reason, "Waiting through reload");
});

test("pause, clear, edit, completion, and blocking cancel waiting deadlines", async () => {
  for (const action of ["pause", "clear", "edit", "complete", "block"] as const) {
    const waiting = await startGoalForTest();
    const goal = requireLastGoal(waiting.mock);
    await requireGoalTool(waiting.mock, "goal_wait").execute(
      `wait-${action}`,
      {
        goal_id: goal.id,
        reason: `Waiting before ${action}`,
        resume_after_ms: MIN_GOAL_WAIT_DELAY_MS,
      },
      new AbortController().signal,
      () => undefined,
      waiting.ctx,
    );

    if (action === "pause" || action === "clear") {
      await waiting.mock.commands.get("goal")?.handler(action, waiting.ctx);
    } else if (action === "edit") {
      await waiting.mock.commands.get("goal")?.handler("edit revised objective", waiting.ctx);
    } else if (action === "complete") {
      await requireGoalTool(waiting.mock, "goal_complete").execute(
        "complete-waiting",
        { goal_id: goal.id, evidence: "The monitored work is complete and verified." },
        new AbortController().signal,
        () => undefined,
        waiting.ctx,
      );
    } else {
      await requireGoalTool(waiting.mock, "goal_blocked").execute(
        "block-waiting",
        {
          goal_id: goal.id,
          reason: "External system permanently rejected access",
          evidence: "The same rejection was verified in three separate goal turns.",
          repeated_turns: 3,
        },
        new AbortController().signal,
        () => undefined,
        waiting.ctx,
      );
    }

    const messagesAfterAction = goalPromptCount(waiting.mock);
    assert.equal(lastGoal(waiting.mock)?.waiting, undefined, action);
    await vi.advanceTimersByTimeAsync(MIN_GOAL_WAIT_DELAY_MS);
    assert.equal(goalPromptCount(waiting.mock), messagesAfterAction, action);
  }
});

test("failed edit and replacement delivery restore the exact waiting goal and deadline", async () => {
  for (const command of ["edit revised objective", "replacement objective"] as const) {
    const waiting = await startGoalForTest();
    const goal = requireLastGoal(waiting.mock);
    await requireGoalTool(waiting.mock, "goal_wait").execute(
      "wait-rollback",
      {
        goal_id: goal.id,
        reason: "Waiting before failed delivery",
        resume_after_ms: MIN_GOAL_WAIT_DELAY_MS,
      },
      new AbortController().signal,
      () => undefined,
      waiting.ctx,
    );
    const resumeAt = Date.now() + MIN_GOAL_WAIT_DELAY_MS;
    await vi.advanceTimersByTimeAsync(1_000);
    const sendUserMessage = waiting.mock.rawPi.sendUserMessage;
    const failedSend = vi.fn(() => {
      throw new Error("delivery failed");
    });
    waiting.mock.rawPi.sendUserMessage = failedSend;

    await waiting.mock.commands.get("goal")?.handler(command, waiting.ctx);
    assert.equal(failedSend.mock.calls.length, 1);
    const restored = requireLastGoal(waiting.mock);
    assert.equal(restored.id, goal.id);
    assert.deepEqual(restored.waiting, {
      reason: "Waiting before failed delivery",
      resumeAt,
    });

    waiting.mock.rawPi.sendUserMessage = sendUserMessage;
    await vi.advanceTimersByTimeAsync(resumeAt - Date.now() - 1);
    assert.equal(goalPromptCount(waiting.mock), 1);
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(continuationMessages(waiting.mock).length, 1);
    assert.equal(waiting.mock.sentUserMessages.length, 1);
    assert.equal(vi.getTimerCount(), 0);
  }
});

test("session restore keeps a default deadline absolute and wakes once even if the setting is now Off", async () => {
  const original = await startGoalForTest();
  const goal = requireLastGoal(original.mock);
  await requireGoalTool(original.mock, "goal_wait").execute(
    "wait-restore",
    { goal_id: goal.id, reason: "Waiting across reload" },
    new AbortController().signal,
    () => undefined,
    original.ctx,
  );
  const stored = structuredClone(requireLastGoal(original.mock));
  await original.mock.events.get("session_shutdown")?.[0]?.({}, original.ctx);

  await vi.advanceTimersByTimeAsync(400);
  const restored = restoreStoredGoalForTest(stored, [], {}, WAIT_DEADLINE_OFF_SETTINGS_PATH);
  assert.deepEqual(requireLastGoal(restored.mock).waiting, stored.waiting);
  assert.equal(goalPromptCount(restored.mock), 0);
  await vi.advanceTimersByTimeAsync(300_000 - 401);
  assert.equal(goalPromptCount(restored.mock), 0);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(continuationMessages(restored.mock).length, 1);
  assert.equal(requireLastGoal(restored.mock).waiting, undefined);
  await vi.runOnlyPendingTimersAsync();
  assert.equal(goalPromptCount(restored.mock), 1);
});

test("session restore does not add a default deadline to a legacy indefinite wait", async () => {
  const stored = createGoal("restore legacy wait", undefined, 0);
  stored.waiting = { reason: "Legacy indefinite wait" };
  stored.activeStartedAt = undefined;
  const restored = restoreStoredGoalForTest(stored);

  assert.equal(vi.getTimerCount(), 0);
  await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
  await restored.mock.events.get("agent_settled")?.[0]?.({}, restored.ctx);
  assert.equal(goalPromptCount(restored.mock), 0);
  assert.deepEqual(requireLastGoal(restored.mock).waiting, stored.waiting);
});

test("waiting excludes idle wall time from active elapsed accounting", async () => {
  const waiting = await startGoalForTest();
  const goal = requireLastGoal(waiting.mock);
  await vi.advanceTimersByTimeAsync(5_000);
  await requireGoalTool(waiting.mock, "goal_wait").execute(
    "wait-time",
    { goal_id: goal.id, reason: "Waiting for time evidence" },
    new AbortController().signal,
    () => undefined,
    waiting.ctx,
  );
  assert.equal(requireLastGoal(waiting.mock).timeUsedSeconds, 5);

  await vi.advanceTimersByTimeAsync(10_000);
  waiting.mock.events.get("input")?.[0]?.({ source: "interactive", text: "wake now" }, waiting.ctx);
  assert.equal(requireLastGoal(waiting.mock).timeUsedSeconds, 5);

  await vi.advanceTimersByTimeAsync(2_000);
  await waiting.mock.commands.get("goal")?.handler("status", waiting.ctx);
  assert.equal(requireLastGoal(waiting.mock).timeUsedSeconds, 7);
});
