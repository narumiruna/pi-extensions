import assert from "node:assert/strict";
import { test, vi } from "vitest";
import {
  continuationMessages,
  LOW_LIMITS_SETTINGS_PATH,
  ONE_TURN_LIMIT_SETTINGS_PATH,
  requireGoalTool,
  requireLastGoal,
  startContinuation,
  startGoalForTest,
  UNLIMITED_SETTINGS_PATH,
} from "./support/goal-fixture.js";

async function kickoff(settings = LOW_LIMITS_SETTINGS_PATH) {
  let aborts = 0;
  const { mock, ctx } = await startGoalForTest({ abort: () => aborts++ }, "finish", settings);
  const emit = (name: string, event = {}) => mock.events.get(name)?.[0]?.(event, ctx);
  const start = () => emit("before_agent_start", { prompt: mock.sentUserMessages.at(-1)?.text });
  start();
  const goal = () => requireLastGoal(mock);
  const turn = (stopReason = "toolUse") =>
    emit("turn_end", { message: { role: "assistant", stopReason, content: [] } });
  const wait = async () => {
    const result = await requireGoalTool(mock, "goal_wait").execute(
      "wait",
      { goal_id: goal().id, reason: "External job", resume_after_ms: 60_000 },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(result.terminate, true);
    turn();
    await emit("agent_end", { messages: [{ role: "assistant", stopReason: "toolUse" }] });
    await emit("agent_settled");
  };
  return {
    mock,
    ctx,
    emit,
    start,
    turn,
    goal,
    wait,
    aborts: () => aborts,
    command: (args: string) => mock.commands.get("goal")?.handler(args, ctx),
  };
}

test.each(["kickoff", "resume", "edit"])("%s exempts only the direct response of a tool loop", async (action) => {
  const f = await kickoff();
  if (action !== "kickoff") {
    f.turn();
    f.turn();
    if (action === "resume") await f.command("pause");
    await f.command(action === "resume" ? "resume" : "edit revised objective");
    f.start();
  }
  const before = f.aborts();
  for (const used of [0, 1, 2, 3]) {
    f.turn();
    assert.equal(f.goal().automaticModelTurns, used);
    assert.equal(f.goal().status, used === 3 ? "paused" : "active");
  }
  assert.equal(f.goal().safetyPauseCause, "continuation_limit");
  assert.equal(f.aborts(), before + 1);
});

test.each(["message_start", "before_agent_start"])("a queued steer grants one exemption at %s", async (boundary) => {
  const f = await kickoff(ONE_TURN_LIMIT_SETTINGS_PATH);
  const text = "new evidence";
  f.emit("input", { source: "interactive", text, streamingBehavior: "steer" });
  f.turn();
  if (boundary === "message_start") f.emit(boundary, { message: { role: "user", content: text } });
  else f.emit(boundary, { prompt: text });
  f.turn();
  assert.equal(f.goal().automaticModelTurns, 0);
  assert.equal(f.goal().status, "active");
  assert.equal(f.aborts(), 0);

  f.turn();
  assert.equal(f.goal().automaticModelTurns, 1);
  assert.equal(f.goal().safetyPauseCause, "continuation_limit");
  assert.equal(f.aborts(), 1);
});

test("Unlimited still counts work and an interactive steer grants one new direct response", async () => {
  const f = await kickoff(UNLIMITED_SETTINGS_PATH);
  for (let i = 0; i < 81; i++) f.turn();
  assert.equal(f.goal().automaticModelTurns, 80);
  assert.equal(f.goal().status, "active");
  f.emit("input", { source: "interactive", text: "new evidence", streamingBehavior: "steer" });
  assert.equal(f.goal().automaticModelTurns, 80);
  f.turn();
  assert.equal(f.goal().automaticModelTurns, 81);
  f.emit("message_start", { message: { role: "user", content: "new evidence" } });
  f.turn();
  assert.equal(f.goal().automaticModelTurns, 0);
  f.turn("aborted");
  assert.equal(f.goal().automaticModelTurns, 0);
  f.turn();
  assert.equal(f.goal().automaticModelTurns, 1);
});

test.each(["error", "length"])("manual %s recovery cannot renew the direct exemption", async (stopReason) => {
  const f = await kickoff(ONE_TURN_LIMIT_SETTINGS_PATH);
  const message = { role: "assistant", stopReason, errorMessage: "HTTP 524: upstream timeout", content: [] };
  f.emit("turn_end", { message });
  await f.emit("agent_end", { messages: [message] });
  if (stopReason === "length") f.emit("session_before_compact", { reason: "overflow", willRetry: true });
  f.emit("agent_start");
  f.turn();
  assert.equal(f.goal().safetyPauseCause, "continuation_limit");
});

test("a retryable error after a manual tool call enforces the cap at agent_end", async () => {
  const f = await kickoff(ONE_TURN_LIMIT_SETTINGS_PATH);
  f.turn();
  const message = { role: "assistant", stopReason: "error", errorMessage: "HTTP 524: upstream timeout", content: [] };
  f.emit("turn_end", { message });
  await f.emit("agent_end", { messages: [message] });
  assert.equal(f.goal().safetyPauseCause, "continuation_limit");
  assert.equal(f.aborts(), 1);
});

test("wakes share the remaining allowance; explicit wait resume does not reset it", async () => {
  const f = await kickoff();
  try {
    await f.wait();
    const id = f.goal().id;
    for (const used of [1, 2]) {
      f.emit("message_start", { message: { role: "custom", customType: "job", content: "progress" } });
      assert.equal(f.goal().automaticModelTurns, used - 1);
      await f.wait();
      assert.equal(f.goal().automaticModelTurns, used);
    }
    await f.command("resume");
    f.start();
    await f.wait();
    assert.equal(f.goal().automaticModelTurns, 2);
    f.emit("input", { source: "extension", text: "done" });
    f.emit("before_agent_start", { prompt: "done" });
    f.turn();
    assert.equal(f.goal().id, id);
    assert.equal(f.goal().safetyPauseCause, "continuation_limit");
  } finally {
    await f.emit("session_shutdown");
  }
});

test("a hidden deadline wake consumes the final response without a direct exemption", async () => {
  vi.useFakeTimers();
  const f = await kickoff(ONE_TURN_LIMIT_SETTINGS_PATH);
  try {
    await f.wait();
    assert.equal(f.goal().automaticModelTurns, 0);
    assert.equal(continuationMessages(f.mock).length, 0);
    await vi.advanceTimersByTimeAsync(60_000);
    const wake = startContinuation(f.mock, f.ctx);
    assert.equal(wake.display, false);
    assert.equal(wake.details.goalId, f.goal().id);
    f.turn();
    assert.equal(f.goal().automaticModelTurns, 1);
    assert.equal(f.goal().safetyPauseCause, "continuation_limit");
    assert.equal(f.aborts(), 1);
    await f.emit("agent_end", { messages: [{ role: "assistant", stopReason: "aborted" }] });
    await f.emit("agent_settled");
    assert.equal(f.mock.sentUserMessages.length, 1);
    assert.equal(continuationMessages(f.mock).length, 1);
  } finally {
    await f.emit("session_shutdown");
    vi.useRealTimers();
  }
});

test("post-wait calls terminate without aborting the Goal or changing its deadline", async () => {
  const f = await kickoff();
  try {
    await f.wait();
    const before = f.goal();
    assert.ok(before.waiting?.resumeAt);
    for (const toolName of ["bash", "goal_complete", "goal_blocked", "goal_wait"]) {
      const result = f.emit("tool_call", { toolName, toolCallId: "late" }) as { block?: boolean; terminate?: boolean };
      assert.equal(result?.block, true);
      assert.equal(result?.terminate, true);
    }
    assert.deepEqual(f.goal(), before);
    assert.equal(f.aborts(), 0);
    f.emit("message_start", { message: { role: "custom", customType: "job", content: "done" } });
    assert.equal(f.emit("tool_call", { toolName: "bash", toolCallId: "fresh" }), undefined);
  } finally {
    await f.emit("session_shutdown");
  }
});
