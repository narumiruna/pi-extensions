import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import {
  assertActiveGoalContract,
  assertContinuations,
  assertNativeRetries,
  completionResponse,
  createHarness,
  goalIdFromContext,
  persistedGoalHistory,
  persistedGoalState,
  persistedGoalStatus,
  providerError,
  waitForSettlement,
} from "./goal-runtime-harness.mjs";

function waitCall(context) {
  return fauxToolCall("goal_wait", {
    goal_id: goalIdFromContext(context),
    reason: "Wait for the arranged external review",
    resume_after_ms: 60_000,
  });
}

function waitResponse(context) {
  return fauxAssistantMessage(waitCall(context));
}

export async function unattendedRunScenario() {
  const probe = () => fauxAssistantMessage(fauxToolCall("budget_probe", {}));
  const limits = { continuationLimits: { automaticTurns: 2, noProgressTurns: null } };
  const loop = await createHarness([probe, probe, probe, completionResponse], {}, undefined, limits);
  try {
    await loop.session.prompt("/goal bound the initial tool loop");
    await waitForSettlement(loop, "initial response limit");
    assert.equal(loop.faux.state.callCount, 3);
    assertContinuations(loop, []);
    assert.equal(loop.lifecycleEvents.filter((event) => event === "budget_probe_execute").length, 3);
    assert.equal(persistedGoalState(loop.session)?.goal?.safetyPauseCause, "continuation_limit");
  } finally {
    await loop.cleanup();
  }

  const wakes = await createHarness([waitResponse, waitResponse, waitResponse], {}, undefined, limits);
  try {
    await wakes.session.prompt("/goal bound repeated external wakes");
    await waitForSettlement(wakes, "initial wait");
    const id = persistedGoalState(wakes.session)?.goal?.id;
    for (const used of [1, 2]) {
      await wakes.session.sendCustomMessage(
        { customType: "job", content: "External review progress", display: false },
        { triggerTurn: true },
      );
      await wakes.session.waitForIdle();
      const goal = persistedGoalState(wakes.session)?.goal;
      assert.equal(goal?.id, id);
      assert.equal(goal.automaticModelTurns, used);
      assert.equal(goal.status, used === 2 ? "paused" : "active");
      assert.equal(Boolean(goal.waiting), used === 1);
    }
    assert.equal(wakes.faux.state.callCount, 3);
    assertContinuations(wakes, []);
  } finally {
    await wakes.cleanup();
  }
}

export async function standaloneWaitScenario() {
  for (const waitFirst of [true, false]) {
    const harness = await createHarness([
      (context) => {
        const calls = [waitCall(context), fauxToolCall("budget_probe", {})];
        return fauxAssistantMessage(waitFirst ? calls : calls.reverse());
      },
      waitResponse,
      completionResponse,
    ]);
    try {
      await harness.session.prompt("/goal reject mixed waits before either call executes");
      await waitForSettlement(harness, "corrected wait");
      const results = harness.sdkEvents.filter((event) => event.type === "tool_execution_end");
      assert.deepEqual(
        results.map((event) => event.isError),
        [true, true, false],
      );
      assert.equal(harness.lifecycleEvents.includes("budget_probe_execute"), false);
      assert.ok(persistedGoalState(harness.session)?.goal?.waiting);
      assert.equal(harness.faux.state.callCount, 2);
      assertContinuations(harness, []);
    } finally {
      await harness.cleanup();
    }
  }

  let declarations;
  const directWait = (context) => {
    declarations = context.messages.flatMap((message) => message.toolsAdded ?? []).map((tool) => tool.name);
    return waitResponse(context);
  };
  const only = await createHarness([directWait, completionResponse], {}, undefined, undefined, {
    codemode: { mode: "only" },
  });
  try {
    await only.session.prompt("/goal wait with codemode only");
    await waitForSettlement(only, "direct wait in codemode only");
    assert.deepEqual(declarations.sort(), ["codemode", "goal_blocked", "goal_complete", "goal_wait"]);
    assert.ok(persistedGoalState(only.session)?.goal?.waiting);
    assert.equal(only.faux.state.callCount, 1);
    await only.session.prompt("The review is complete.");
    await only.session.waitForIdle();
    assert.equal(persistedGoalStatus(only.session), null);
    assert.equal(only.faux.state.callCount, 2);
    assertContinuations(only, [], 2);
  } finally {
    await only.cleanup();
  }
}

export async function lateWorkAfterWaitScenario() {
  for (const lateResponse of [
    providerError("Invalid request"),
    providerError("HTTP 503: temporary failure"),
    fauxAssistantMessage(fauxToolCall("budget_probe", {})),
  ]) {
    // Another extension can request a provider turn even when the whole batch terminates.
    const harness = await createHarness(
      [waitResponse, lateResponse, completionResponse],
      {},
      undefined,
      undefined,
      {},
      undefined,
      (pi) =>
        pi.on("turn_end", (event) => {
          if (event.toolResults.some((result) => result.toolName === "goal_wait")) return { continue: true };
        }),
    );
    try {
      await harness.session.prompt("/goal preserve an accepted wait after late provider work");
      await waitForSettlement(harness, "explicit wait followed by late provider work");
      assert.equal(harness.lifecycleEvents.includes("budget_probe_execute"), false);
      const reason = "Wait for the arranged external review";
      const goal = persistedGoalState(harness.session)?.goal;
      assert.equal(goal?.status, "active");
      assert.equal(goal.waiting?.reason, reason);
      assert.ok(goal.waiting.resumeAt > Date.now(), "the original deadline must remain armed");
      const accepted = persistedGoalHistory(harness.session).find((entry) => entry.waiting?.reason === reason);
      assert.deepEqual(goal.waiting, accepted?.waiting);
      assert.equal(harness.faux.state.callCount, 2);
      assert.equal(harness.faux.getPendingResponseCount(), 1);
      assertContinuations(harness, []);
      assertNativeRetries(harness, [], false);
      assertActiveGoalContract(harness.session, goal.id);
      await harness.session.prompt("The external review is complete; finish the same Goal.");
      await harness.session.waitForIdle();
      assert.equal(harness.faux.state.callCount, 3);
      assertContinuations(harness, [], 2);
      assert.equal(persistedGoalStatus(harness.session), null);
      assert.deepEqual(new Set(persistedGoalHistory(harness.session).map((entry) => entry.id)), new Set([goal.id]));
      assert.deepEqual(
        harness.sdkEvents.filter((event) => event.type === "agent_settled").map((event) => event.providerCalls),
        [2, 3],
      );
    } finally {
      await harness.cleanup();
    }
  }
  console.log("explicit waits: mixed calls rejected, deadline retained after late errors, same-ID wakes verified");
}
