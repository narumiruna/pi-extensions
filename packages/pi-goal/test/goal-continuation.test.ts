import assert from "node:assert/strict";
import { type ExtensionContext, SessionManager } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { GoalCommandController } from "../src/commands.js";
import { registerGoalLifecycle } from "../src/lifecycle.js";
import { GoalRunController } from "../src/run-protocol.js";
import { createGoal, GoalRuntime } from "../src/runtime.js";
import {
  continuationMessages,
  goalPromptCount,
  lastGoalStatus,
  registerGoal,
  requireGoalTool,
  requireLastGoal,
  STALE_GOAL_TOOL_REASON,
  startContinuation,
  startGoalForTest,
} from "./support/goal-fixture.js";

test("agent_settled dispatches one idle continuation after agent_end records intent", async () => {
  const settled = await startGoalForTest();

  await settled.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    settled.ctx,
  );
  assert.equal(settled.mock.sentUserMessages.length, 1);

  await settled.mock.events.get("agent_settled")?.[0]?.({}, settled.ctx);
  assert.equal(settled.mock.sentUserMessages.length, 1);
  const [message] = continuationMessages(settled.mock);
  assert.equal(message.display, false);
  assert.deepEqual(settled.mock.sentMessages.find((sent) => sent.message === message)?.options, {
    triggerTurn: true,
    deliverAs: "followUp",
  });
  assert.match(message.content, /automatic continuation #1/i);
  assert.equal(message.details.goalId, requireLastGoal(settled.mock).id);
  assert.equal(message.details.iteration, 1);
  assert.ok(message.content.endsWith(`<!-- pi-goal-continuation:${message.details.marker} -->`));

  await settled.mock.events.get("agent_settled")?.[0]?.({}, settled.ctx);
  assert.equal(continuationMessages(settled.mock).length, 1);
});

test("agent_settled retains intent until idle and pending-message gates allow dispatch", async () => {
  let idle = false;
  let pending = true;
  const settled = await startGoalForTest({
    isIdle: () => idle,
    hasPendingMessages: () => pending,
  });

  await settled.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    settled.ctx,
  );
  await settled.mock.events.get("agent_settled")?.[0]?.({}, settled.ctx);
  assert.equal(goalPromptCount(settled.mock), 1);

  idle = true;
  await settled.mock.events.get("agent_settled")?.[0]?.({}, settled.ctx);
  assert.equal(goalPromptCount(settled.mock), 1);

  pending = false;
  await settled.mock.events.get("agent_settled")?.[0]?.({}, settled.ctx);
  assert.equal(continuationMessages(settled.mock).length, 1);
});

test("failed settled dispatch retains intent for a later idle retry", async () => {
  const retried = await startGoalForTest();
  await retried.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    retried.ctx,
  );

  const send = retried.mock.rawPi.sendMessage;
  retried.mock.rawPi.sendMessage = () => {
    throw new Error("runtime unavailable");
  };
  await retried.mock.events.get("agent_settled")?.[0]?.({}, retried.ctx);
  assert.equal(goalPromptCount(retried.mock), 1);
  assert.match(retried.notifications.at(-1)?.message ?? "", /runtime unavailable/i);

  retried.mock.rawPi.sendMessage = send;
  await retried.mock.events.get("agent_settled")?.[0]?.({}, retried.ctx);
  assert.equal(continuationMessages(retried.mock).length, 1);
});

test("new work supersedes an older continuation intent before it settles", async () => {
  const superseded = await startGoalForTest();
  await superseded.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    superseded.ctx,
  );

  superseded.mock.events.get("before_agent_start")?.[0]?.(
    { prompt: "queued user work", systemPrompt: "base" },
    superseded.ctx,
  );
  await superseded.mock.events.get("agent_settled")?.[0]?.({}, superseded.ctx);

  assert.equal(goalPromptCount(superseded.mock), 1);
});

test("newer work supersedes an accepted continuation delivery that lost the start race", async () => {
  const raced = await startGoalForTest();
  await raced.mock.events.get("agent_end")?.[0]?.({ messages: [{ role: "assistant", stopReason: "stop" }] }, raced.ctx);
  await raced.mock.events.get("agent_settled")?.[0]?.({}, raced.ctx);
  const [stale] = continuationMessages(raced.mock);

  raced.mock.events.get("before_agent_start")?.[0]?.(
    { prompt: "newer extension work", systemPrompt: "base" },
    raced.ctx,
  );
  await raced.mock.events.get("agent_end")?.[0]?.({ messages: [{ role: "assistant", stopReason: "stop" }] }, raced.ctx);
  await raced.mock.events.get("agent_settled")?.[0]?.({}, raced.ctx);
  assert.equal(continuationMessages(raced.mock).length, 2);
  const message = { ...stale, role: "custom" };
  raced.mock.events.get("message_start")?.[0]?.({ message }, raced.ctx);
  const rejected = raced.mock.events.get("context")?.[0]?.({ messages: [message] }, raced.ctx) as {
    messages: unknown[];
  };
  assert.ok(!rejected.messages.includes(message));
  const next = startContinuation(raced.mock, raced.ctx);
  assert.notEqual(next.details.marker, stale.details.marker);
  const later = raced.mock.events.get("context")?.[0]?.({ messages: [message, next] }, raced.ctx) as {
    messages: unknown[];
  };
  assert.equal(later.messages[0], next);
});

test.each(["context", "turn_end"])("stale %s cannot clear a same-iteration replacement", (boundary) => {
  const mock = createMockPi({ activeTools: ["goal_complete", "goal_blocked"] });
  const runtime = new GoalRuntime(mock.pi);
  const runs = new GoalRunController(runtime, new GoalCommandController(runtime));
  registerGoalLifecycle(mock.pi, runtime, runs);
  const ctx = createMockContext().ctx as ExtensionContext;
  assert.ok(runtime.acquireWorkflow(ctx.sessionManager));
  const goal = createGoal("finish", undefined, 0);
  runtime.activeGoal = goal;

  assert.ok(runtime.requestContinuation(goal));
  assert.ok(runtime.dispatchContinuationIfSettled(ctx));
  const previous = { ...continuationMessages(mock)[0], role: "custom" };
  mock.events.get("message_start")?.[0]?.({ message: previous }, ctx);

  function replaceDelivery() {
    runtime.cancelContinuationWork();
    assert.ok(runtime.requestContinuation(goal));
    assert.ok(runtime.dispatchContinuationIfSettled(ctx));
  }

  if (boundary === "context") {
    const result = mock.events.get("context")?.[0]?.(
      { messages: [previous] },
      {
        ...ctx,
        hasPendingMessages() {
          replaceDelivery();
          return false;
        },
      },
    ) as { messages: unknown[] };
    assert.ok(!result.messages.includes(previous));
  } else {
    replaceDelivery();
    mock.events.get("turn_end")?.[0]?.({ message: { role: "assistant", stopReason: "aborted" } }, ctx);
    assert.equal(mock.entries.at(-1)?.customType, "pi-goal-rejected-continuation");
  }

  const next = continuationMessages(mock)[1];
  assert.equal(previous.details.iteration, next.details.iteration);
  assert.notEqual(previous.details.marker, next.details.marker);
  assert.equal(runtime.hasOwnedPromptBoundary(previous.content), false);
  assert.equal(runtime.hasOwnedPromptBoundary(next.content), false);
  assert.equal(runtime.continuationDelivery?.marker, next.details.marker);
  startContinuation(mock, ctx);
  assert.equal(runtime.agentRunGoalId, goal.id);
  assert.equal(runtime.continuationDelivery, undefined);
});

test("a failed send cannot roll back over a reentrant reissue for the same Goal", () => {
  const mock = createMockPi({ activeTools: ["goal_complete", "goal_blocked"] });
  const runtime = new GoalRuntime(mock.pi);
  const ctx = createMockContext().ctx as ExtensionContext;
  assert.ok(runtime.acquireWorkflow(ctx.sessionManager));
  const goal = createGoal("finish", undefined, 0);
  runtime.activeGoal = goal;
  runtime.requestContinuation(goal);
  const previous = runtime.continuationIntent;
  mock.rawPi.sendMessage = () => {
    runtime.cancelContinuationWork();
    assert.ok(runtime.requestContinuation(goal));
    throw new Error("failed after reentry");
  };
  assert.equal(runtime.dispatchContinuationIfSettled(ctx), false);
  assert.ok(runtime.continuationIntent);
  assert.notEqual(runtime.continuationIntent.marker, previous?.marker);
  assert.equal(runtime.continuationDelivery, undefined);
});

async function scheduledContinuation(overrides = {}) {
  let aborts = 0;
  const { mock, ctx } = await startGoalForTest({ ...overrides, abort: () => aborts++ });
  await mock.events.get("agent_end")?.[0]?.({ messages: [{ role: "assistant", stopReason: "stop" }] }, ctx);
  await mock.events.get("agent_settled")?.[0]?.({}, ctx);
  const [sent] = continuationMessages(mock);
  assert.ok(sent);
  const message = { ...sent, role: "custom", timestamp: 1 };
  return { mock, ctx, message, aborts: () => aborts };
}

test.each(["goalId", "iteration", "marker", "content", "display"])(
  "rejects a continuation with changed %s before the model request",
  async (field) => {
    const { mock, ctx, message, aborts } = await scheduledContinuation();
    const invalid = structuredClone(message);
    if (field === "content") invalid.content += " extra";
    else if (field === "display") Object.assign(invalid, { display: true });
    else if (field === "iteration") invalid.details.iteration++;
    else Object.assign(invalid.details, { [field]: "other" });
    mock.events.get("message_start")?.[0]?.({ message: invalid }, ctx);
    const result = mock.events.get("context")?.[0]?.({ messages: [invalid] }, ctx) as { messages: unknown[] };
    assert.equal(aborts(), 1);
    assert.ok(!result.messages.includes(invalid));
    assert.equal(requireLastGoal(mock).automaticModelTurns, 0);
  },
);

test("a consumed ticket cannot authorize a replay or erase the original from the session projection", async () => {
  const { mock, ctx, message, aborts } = await scheduledContinuation();
  const first = startContinuation(mock, ctx);
  assert.equal(aborts(), 0);
  const response = { role: "assistant", stopReason: "stop", content: [] };
  mock.events.get("turn_end")?.[0]?.({ message: response, toolResults: [] }, ctx);
  await mock.events.get("agent_end")?.[0]?.({ messages: [response] }, ctx);
  const goal = requireLastGoal(mock);
  assert.equal(goal.automaticModelTurns, 1);
  mock.events.get("message_start")?.[0]?.({ message }, ctx);
  const rejected = mock.events.get("context")?.[0]?.({ messages: [first, response, message] }, ctx) as {
    messages: unknown[];
  };
  assert.equal(aborts(), 1);
  assert.ok(rejected.messages.includes(first));
  assert.ok(!rejected.messages.includes(message));
  const aborted = { role: "assistant", stopReason: "aborted" };
  const turn = {
    message: aborted,
    entries: [],
    context: {
      contextEntries: ["original", "replay"].map((id) => ({ sourceEntry: { ...message, id, type: "custom_message" } })),
    },
  };
  assert.deepEqual(mock.events.get("turn_end")?.[0]?.(turn, ctx), {
    entries: [{ type: "context_edit", targetId: "replay", replacement: null }],
  });
  await mock.events.get("agent_end")?.[0]?.({ messages: [aborted] }, ctx);
  assert.deepEqual(requireLastGoal(mock), goal);
  const later = mock.events.get("context")?.[0]?.({ messages: [first, response] }, ctx) as
    | { messages: unknown[] }
    | undefined;
  assert.ok(!later || later.messages.includes(first));
});

test("legacy replay rejection keeps the admitted occurrence before and after reload", async () => {
  const branch: unknown[] = [];
  let retained = branch;
  const sessionManager = { getBranch: () => branch, buildContextEntries: () => retained };
  const { mock, ctx, aborts } = await scheduledContinuation({ sessionManager });
  const first = startContinuation(mock, ctx);
  const entry = { ...first, type: "custom_message", id: "original" };
  const response = { role: "assistant", stopReason: "stop", content: [] };
  branch.push(entry, { type: "message", id: "response", message: response });
  mock.events.get("turn_end")?.[0]?.({ message: response }, ctx);
  await mock.events.get("agent_end")?.[0]?.({ messages: [response] }, ctx);

  const replay = structuredClone(first);
  mock.events.get("message_start")?.[0]?.({ message: replay }, ctx);
  branch.push({ ...entry, id: "replay" });
  function context(messages: unknown[], context = ctx) {
    const result = mock.events.get("context")?.[0]?.({ messages }, context) as { messages: unknown[] } | undefined;
    return result?.messages ?? messages;
  }
  const current = context([first, response, replay]);
  assert.equal(aborts(), 1);
  assert.ok(current.includes(first));
  assert.ok(!current.includes(replay));
  const aborted = { role: "assistant", stopReason: "aborted" };
  mock.events.get("turn_end")?.[0]?.({ message: aborted }, ctx);
  await mock.events.get("agent_end")?.[0]?.({ messages: [aborted] }, ctx);
  const records = mock.entries.filter((item) => item.customType === "pi-goal-rejected-continuation");
  assert.equal(records.length, 1);
  branch.push({ ...records[0], type: "custom", id: "rejection" });

  const later = context([first, response, replay]);
  assert.ok(later.includes(first));
  assert.ok(!later.includes(replay));
  const reopened = createMockContext({ sessionManager });
  await mock.events.get("session_start")?.[0]?.({}, reopened.ctx);
  const restored = { ...first, timestamp: 123 };
  const duplicate = structuredClone(restored);
  assert.deepEqual(context([restored, response, duplicate], reopened.ctx), [restored, response]);
  assert.deepEqual(context([duplicate, aborted], reopened.ctx), [aborted], "a context hook trimmed the prefix");
  retained = branch.slice(2);
  assert.deepEqual(context([duplicate, aborted], reopened.ctx), [aborted]);
});

test("a context edit cannot shift a legacy replay rejection onto the admitted original", async () => {
  const sessionManager = SessionManager.inMemory();
  const append = () =>
    sessionManager.appendCustomMessageEntry("pi-goal-continuation", "Continue", false, { marker: "shared" });
  append();
  const legacyReplay = append();
  sessionManager.appendCustomEntry("pi-goal-rejected-continuation", legacyReplay);
  const newerReplay = append();
  sessionManager.appendContextEdit(newerReplay, null);

  const mock = createMockPi();
  registerGoal(mock.pi);
  const { ctx } = createMockContext({ sessionManager });
  await mock.events.get("session_start")?.[0]?.({}, ctx);
  const { messages } = sessionManager.buildSessionProjection();
  assert.equal(messages.length, 2, "Pi omits the newer replay");
  const result = mock.events.get("context")?.[0]?.({ messages }, ctx) as { messages: unknown[] };
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0], messages[0], "Goal must keep the original, not the legacy replay");
});

test("a visible queue at first context blocks admission and preserves other turn-end drafts", async () => {
  let pending = false;
  const { mock, ctx, message, aborts } = await scheduledContinuation({ hasPendingMessages: () => pending });
  mock.events.get("message_start")?.[0]?.({ message }, ctx);
  pending = true;
  const result = mock.events.get("context")?.[0]?.({ messages: [message] }, ctx) as { messages: unknown[] };
  assert.equal(aborts(), 1);
  assert.ok(!result.messages.includes(message));
  const earlier = { type: "custom", customType: "another-extension" };
  const sourceEntry = { ...message, type: "custom_message", id: "canceled" };
  const turn = {
    message: { role: "assistant", stopReason: "aborted" },
    entries: [earlier],
    context: { contextEntries: [{ sourceEntry }] },
  };
  assert.deepEqual(mock.events.get("turn_end")?.[0]?.(turn, ctx), {
    entries: [earlier, { type: "context_edit", targetId: sourceEntry.id, replacement: null }],
  });
});

test("rejection persists once on hosts without context edits and survives reload", async () => {
  const { mock, ctx, message } = await scheduledContinuation();
  await mock.commands.get("goal")?.handler("clear", ctx);
  startContinuation(mock, ctx);
  const turn = { message: { role: "assistant", stopReason: "aborted" } };
  mock.events.get("turn_end")?.[0]?.(turn, ctx);
  mock.events.get("turn_end")?.[0]?.(turn, ctx);
  const records = mock.entries.filter((entry) => entry.customType === "pi-goal-rejected-continuation");
  assert.equal(records.length, 1);
  const reopened = createMockContext({ sessionManager: { getBranch: () => [{ ...records[0], type: "custom" }] } });
  await mock.events.get("session_start")?.[0]?.({}, reopened.ctx);
  const next = { role: "user", content: "new request" };
  assert.deepEqual(mock.events.get("context")?.[0]?.({ messages: [message, next] }, reopened.ctx), {
    messages: [next],
  });
});

test("native retry keeps a live continuation when routing failed before context", async () => {
  const { mock, ctx, message, aborts } = await scheduledContinuation();
  mock.events.get("message_start")?.[0]?.({ message }, ctx);
  const failure = { role: "assistant", stopReason: "error", errorMessage: "HTTP 524: upstream timeout" };
  mock.events.get("turn_end")?.[0]?.({ message: failure }, ctx);
  mock.events.get("agent_end")?.[0]?.({ messages: [failure] }, ctx);
  mock.events.get("agent_start")?.[0]?.({}, ctx);
  const retry = mock.events.get("context")?.[0]?.({ messages: [message] }, ctx) as { messages: unknown[] } | undefined;
  assert.ok(!retry || retry.messages.includes(message));
  assert.equal(aborts(), 0);
  assert.equal(continuationMessages(mock).length, 1);
});

test("a stale custom trigger cannot stop a replacement goal", async () => {
  let aborts = 0;
  const replaced = await startGoalForTest({ abort: () => aborts++ });
  await replaced.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    replaced.ctx,
  );
  await replaced.mock.events.get("agent_settled")?.[0]?.({}, replaced.ctx);
  const originalGoal = requireLastGoal(replaced.mock);

  await replaced.mock.commands.get("goal")?.handler("replacement objective", replaced.ctx);
  const replacement = requireLastGoal(replaced.mock);
  assert.notEqual(replacement.id, originalGoal.id);

  startContinuation(replaced.mock, replaced.ctx);
  assert.equal(aborts, 1);
  replaced.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "aborted" }] },
    replaced.ctx,
  );
  assert.equal(requireLastGoal(replaced.mock).id, replacement.id);
  assert.equal(lastGoalStatus(replaced.mock), "active");
});

test("pause aborts the current turn, blocks stale tools, and persists paused state", async () => {
  let pauseAborts = 0;
  const paused = await startGoalForTest({ abort: () => pauseAborts++ });
  await paused.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    paused.ctx,
  );
  await paused.mock.events.get("agent_settled")?.[0]?.({}, paused.ctx);
  await paused.mock.commands.get("goal")?.handler("pause", paused.ctx);

  assert.equal(pauseAborts, 1);
  assert.equal(lastGoalStatus(paused.mock), "paused");
  assert.equal(paused.statuses.get("goal"), "paused");
  startContinuation(paused.mock, paused.ctx);
  assert.equal(pauseAborts, 2);
  assert.deepEqual(
    paused.mock.events.get("tool_call")?.[0]?.({ toolName: "bash", toolCallId: "t1", input: {} }, paused.ctx),
    { block: true, reason: STALE_GOAL_TOOL_REASON },
  );
});

test("clear removes goal state without aborting or blocking stale tools", async () => {
  let clearAborts = 0;
  const cleared = await startGoalForTest({ abort: () => clearAborts++ });
  const beforeClearGoal = requireLastGoal(cleared.mock);
  await cleared.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    cleared.ctx,
  );
  await cleared.mock.events.get("agent_settled")?.[0]?.({}, cleared.ctx);
  await cleared.mock.commands.get("goal")?.handler("clear", cleared.ctx);

  assert.equal(clearAborts, 0);
  assert.equal(lastGoalStatus(cleared.mock), null);
  assert.equal(cleared.statuses.get("goal"), undefined);
  startContinuation(cleared.mock, cleared.ctx);
  assert.equal(clearAborts, 1, "abort only the late custom run");
  assert.equal(
    cleared.mock.events.get("tool_call")?.[0]?.({ toolName: "edit", toolCallId: "t-clear", input: {} }, cleared.ctx),
    undefined,
  );

  const tool = requireGoalTool(cleared.mock, "goal_complete");
  const staleCompletion = await tool.execute(
    "call-after-clear",
    { goal_id: beforeClearGoal.id, evidence: "Implemented and verified." },
    new AbortController().signal,
    () => undefined,
    cleared.ctx,
  );

  assert.equal(staleCompletion.terminate, undefined);
  assert.match(staleCompletion.content?.[0]?.text ?? "", /no active goal/i);
});

test("clear releases stale tool-call block from a paused goal", async () => {
  let pauseAborts = 0;
  const paused = await startGoalForTest({ abort: () => pauseAborts++ });
  await paused.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    paused.ctx,
  );

  await paused.mock.commands.get("goal")?.handler("pause", paused.ctx);

  assert.equal(pauseAborts, 1);
  assert.equal(lastGoalStatus(paused.mock), "paused");
  assert.deepEqual(
    paused.mock.events.get("tool_call")?.[0]?.({ toolName: "bash", toolCallId: "t-paused", input: {} }, paused.ctx),
    { block: true, reason: STALE_GOAL_TOOL_REASON },
  );

  await paused.mock.commands.get("goal")?.handler("clear", paused.ctx);

  assert.equal(lastGoalStatus(paused.mock), null);
  assert.equal(paused.statuses.get("goal"), undefined);
  assert.equal(
    paused.mock.events.get("tool_call")?.[0]?.(
      { toolName: "bash", toolCallId: "t-after-clear", input: {} },
      paused.ctx,
    ),
    undefined,
  );
});

test("state changes between agent_end and agent_settled cancel stale continuation intent", async () => {
  for (const action of ["pause", "clear", "replace", "complete"] as const) {
    let aborts = 0;
    const changed = await startGoalForTest({ abort: () => aborts++ });
    const originalGoal = requireLastGoal(changed.mock);
    await changed.mock.events.get("agent_end")?.[0]?.(
      { messages: [{ role: "assistant", stopReason: "stop" }] },
      changed.ctx,
    );

    if (action === "pause" || action === "clear") {
      await changed.mock.commands.get("goal")?.handler(action, changed.ctx);
    } else if (action === "replace") {
      await changed.mock.commands.get("goal")?.handler("replacement objective", changed.ctx);
    } else {
      await requireGoalTool(changed.mock, "goal_complete").execute(
        "complete-before-settled",
        { goal_id: originalGoal.id, evidence: "Implemented and verified." },
        new AbortController().signal,
        () => undefined,
        changed.ctx,
      );
    }

    const messagesBeforeSettled = goalPromptCount(changed.mock);
    await changed.mock.events.get("agent_settled")?.[0]?.({}, changed.ctx);
    assert.equal(
      goalPromptCount(changed.mock),
      messagesBeforeSettled,
      `${action} must not dispatch the stale continuation`,
    );
  }
});

test("lifecycle handlers ignore emits after session shutdown invalidated the context", async () => {
  const settled = await startGoalForTest();
  await settled.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    settled.ctx,
  );
  assert.equal(settled.mock.sentUserMessages.length, 1);
  settled.mock.events.get("session_shutdown")?.[0]?.({}, settled.ctx);

  const staleError = new Error(
    "This extension ctx is stale after session replacement or reload. Do not use a captured pi or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload().",
  );
  let staleReads = 0;
  const staleCtx = new Proxy(
    {},
    {
      get() {
        staleReads += 1;
        throw staleError;
      },
    },
  ) as never;

  // Detached prompts keep emitting on the invalidated runner after /new,
  // /fork, /resume, /switch, or /reload. Every late emit must return before
  // touching the dead ctx.
  for (const name of [
    "session_before_compact",
    "session_compact",
    "input",
    "message_start",
    "context",
    "tool_call",
    "tool_execution_end",
    "before_agent_start",
    "agent_start",
    "turn_end",
    "agent_end",
    "agent_settled",
  ]) {
    for (const handler of settled.mock.events.get(name) ?? []) {
      await handler(
        {
          type: name,
          text: "stray input",
          source: "interactive",
          messages: [{ role: "assistant", stopReason: "stop" }],
          message: { role: "assistant", stopReason: "stop", content: [] },
        },
        staleCtx,
      );
    }
  }

  assert.equal(staleReads, 0);
  assert.equal(goalPromptCount(settled.mock), 1);
});

test("a stale context inside the /goal command resolves quietly", async () => {
  const staleError = new Error(
    "This extension ctx is stale after session replacement or reload. Do not use a captured pi or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload().",
  );
  const staleCtx = new Proxy(
    {},
    {
      get() {
        throw staleError;
      },
    },
  ) as never;
  const mock = createMockPi();
  registerGoal(mock.pi);

  await mock.commands.get("goal")?.handler("resume", staleCtx);
  await mock.commands.get("goal")?.handler("show", staleCtx);

  const realError = new Proxy(
    {},
    {
      get() {
        throw new Error("boom");
      },
    },
  ) as never;
  await assert.rejects(async () => mock.commands.get("goal")?.handler("show", realError), /boom/);
});

test("failed continuation delivery does not rethrow through a stale notification target", async () => {
  const retried = await startGoalForTest();
  await retried.mock.events.get("agent_end")?.[0]?.(
    { messages: [{ role: "assistant", stopReason: "stop" }] },
    retried.ctx,
  );

  retried.mock.rawPi.sendMessage = () => {
    throw new Error("runtime unavailable");
  };
  const staleUi = retried.ctx as { ui: { notify: (message: string, level?: string) => void } };
  staleUi.ui.notify = () => {
    throw new Error("This extension ctx is stale after session replacement or reload. Do not use.");
  };

  await retried.mock.events.get("agent_settled")?.[0]?.({}, retried.ctx);
  assert.equal(retried.mock.sentUserMessages.length, 1);
});
