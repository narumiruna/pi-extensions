import assert from "node:assert/strict";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import {
  assertRequestsWithOptionalCleanup,
  assertUserHistory,
  completionResponse,
  continuationStarts,
  createHarness,
  managedRunStatuses,
  persistedGoalStatus,
  waitFor,
} from "./goal-runtime-harness.mjs";

// Pi defers triggered messages until all agent_settled handlers have returned.
// Wait for the stale delivery itself, not just the run that enqueued it.
async function settledDeliveries(harness, expectedRuns) {
  const settlements = () => harness.sdkEvents.filter((event) => event.type === "agent_settled");
  await waitFor(() => settlements().length >= expectedRuns, "deferred continuation settlement");
  await harness.session.waitForIdle();
  assert.equal(settlements().length, expectedRuns);
  assert.equal(harness.session.pendingMessageCount, 0);
  assertUserHistory(harness.session, 1);
  return continuationStarts(harness).map((event) => event.message);
}

async function checkLaterInput(harness) {
  const calls = harness.requests.length;
  const prompt = "Handle this unrelated user request.";
  harness.faux.setResponses([fauxAssistantMessage("Ordinary response.")]);
  await harness.session.prompt(prompt);
  await harness.session.waitForIdle();
  assert.equal(harness.faux.state.callCount, calls + 1);
  assert.equal(harness.requests.at(-1).aborted, false);
  assert.ok(harness.requests.at(-1).messages.includes(prompt));
  assert.equal(assertUserHistory(harness.session, 2).at(-1), prompt);
}

function providerContinuations(request) {
  return request.messages.filter((text) => /pi-goal-continuation:|This is automatic continuation #/u.test(text));
}

async function cancelledDelivery(cancelAt) {
  const runId = crypto.randomUUID();
  const harness = await createHarness(
    [fauxAssistantMessage("Unfinished kickoff."), fauxAssistantMessage("Aborted cleanup.")],
    {},
    undefined,
    { rpc: { enabled: true } },
    {},
    { runId, objective: `cancel the deferred continuation at ${cancelAt}` },
    (pi) => {
      // This observer runs after Goal: the trigger is already enqueued or has just been claimed.
      let cancelled = false;
      pi.on(cancelAt, (event) => {
        if (cancelled || (cancelAt === "message_start" && event.message.customType !== "pi-goal-continuation")) return;
        cancelled = true;
        pi.events.emit("pi-goal:cancel", { runId, reason: "Cancel before provider admission." });
      });
    },
  );
  try {
    const deliveries = await settledDeliveries(harness, 2);
    assert.equal(deliveries.length, 1, "the cancelled trigger must actually reach Pi");
    assert.equal(deliveries[0].display, false);
    assert.ok(
      !harness.session.sessionManager
        .buildSessionProjection()
        .messages.some((message) => message.customType === "pi-goal-continuation"),
      "compaction and restored context must not include the canceled prompt",
    );
    assertRequestsWithOptionalCleanup(harness, 1);
    assert.deepEqual(managedRunStatuses(harness), ["active", "paused"]);
    await checkLaterInput(harness);
    assert.equal(persistedGoalStatus(harness.session), "paused");
    for (const request of harness.requests) assert.deepEqual(providerContinuations(request), []);
  } finally {
    await harness.cleanup();
  }
}

async function abortBeforeRequest() {
  const harness = await createHarness(
    [fauxAssistantMessage("Unfinished kickoff."), fauxAssistantMessage("Aborted cleanup.")],
    {},
    undefined,
    undefined,
    {},
    undefined,
    (pi) => {
      pi.on("message_start", (event, ctx) => {
        if (event.message.customType === "pi-goal-continuation") ctx.abort();
      });
    },
  );
  try {
    await harness.session.prompt("/goal Stop on Escape");
    await settledDeliveries(harness, 2);
    assertRequestsWithOptionalCleanup(harness, 1);
    assert.equal(persistedGoalStatus(harness.session), "paused");
    await checkLaterInput(harness);
    for (const request of harness.requests) assert.deepEqual(providerContinuations(request), []);
  } finally {
    await harness.cleanup();
  }
}

async function inputDuringStartup(behavior) {
  const prompt = "Handle this user message.";
  const steer = behavior === "steer";
  const harness = await createHarness(
    steer
      ? [fauxAssistantMessage("Unfinished kickoff."), completionResponse]
      : [fauxAssistantMessage("Unfinished kickoff."), fauxAssistantMessage("Finishing this turn."), completionResponse],
    {},
    undefined,
    undefined,
    {},
    undefined,
    (pi) => {
      pi.on("before_agent_start", async (event) => {
        if (event.message?.customType !== "pi-goal-continuation") return;
        await harness.session.prompt(prompt, { streamingBehavior: behavior });
      });
    },
  );
  try {
    await harness.session.prompt("/goal Handle input during startup");
    await waitFor(() => harness.sdkEvents.filter((event) => event.type === "agent_settled").length >= 2, behavior);
    await harness.session.waitForIdle();
    assert.equal(harness.session.pendingMessageCount, 0, "a new user message must not be stranded");
    assert.equal(assertUserHistory(harness.session, 2).at(-1), prompt);
    assert.equal(harness.requests.length, steer ? 2 : 3);
    assert.ok(harness.requests.at(-1).messages.includes(prompt));
    assert.equal(providerContinuations(harness.requests[1]).length, steer ? 0 : 1);
    assert.equal(persistedGoalStatus(harness.session), null);
  } finally {
    await harness.cleanup();
  }
}

async function editDuringStartup() {
  const restored = [];
  let edited = false;
  const harness = await createHarness(
    [fauxAssistantMessage("Unfinished kickoff."), completionResponse],
    {},
    undefined,
    undefined,
    {},
    undefined,
    (pi) => {
      pi.on("before_agent_start", async (event) => {
        if (edited || event.message?.customType !== "pi-goal-continuation") return;
        edited = true;
        await harness.session.prompt("/goal edit Updated objective");
      });
    },
  );
  try {
    await harness.session.bindExtensions({
      mode: "tui",
      abortHandler: () => {
        const { steering, followUp } = harness.session.clearQueue();
        restored.push(...steering, ...followUp);
        void harness.session.abort();
      },
    });
    await harness.session.prompt("/goal Initial objective");
    await waitFor(() => harness.sdkEvents.filter((event) => event.type === "agent_settled").length >= 2, "edited Goal");
    await harness.session.waitForIdle();
    assert.deepEqual(restored, [], "do not return a replacement Goal to the editor");
    assert.equal(harness.requests.length, 2);
    assert.equal(harness.requests[1].aborted, false);
    assert.ok(harness.requests[1].messages.some((text) => text.includes("Updated objective")));
    assert.deepEqual(providerContinuations(harness.requests[1]), []);
    assertUserHistory(harness.session, 2);
    assert.equal(persistedGoalStatus(harness.session), null);
  } finally {
    await harness.cleanup();
  }
}

async function competingCustomRun() {
  const job = { customType: "job", content: "Handle the external review first.", display: false };
  const harness = await createHarness(
    [
      fauxAssistantMessage("Unfinished kickoff."),
      fauxAssistantMessage("External review handled."),
      completionResponse,
      fauxAssistantMessage("Aborted cleanup."),
    ],
    {},
    undefined,
    undefined,
    {},
    undefined,
    (pi) => {
      let sent = false;
      pi.on("agent_settled", () => {
        if (sent) return;
        sent = true;
        pi.sendMessage(job, { triggerTurn: true, deliverAs: "followUp" });
      });
    },
    { observerFirst: true },
  );
  try {
    await harness.session.prompt("/goal let the earlier settled custom trigger run first");
    // The competing run's nested settlement delivers fresh work before Pi drains the original trigger.
    const deliveries = await settledDeliveries(harness, 4);
    assert.deepEqual(
      deliveries.map((message) => message.details.iteration),
      [2, 1],
    );
    const [fresh, stale] = deliveries;
    assert.equal(fresh.details.goalId, stale.details.goalId);
    assert.notEqual(fresh.details.marker, stale.details.marker);
    assertRequestsWithOptionalCleanup(harness, 3);
    assert.ok(!harness.requests[0].messages.includes(job.content));
    assert.ok(harness.requests[1].messages.includes(job.content));
    assert.equal(persistedGoalStatus(harness.session), null);
    await checkLaterInput(harness);
    // The valid prompt remains in the cached prefix. The stale one must never enter any request.
    for (const [index, request] of harness.requests.entries()) {
      assert.deepEqual(providerContinuations(request), index < 2 ? [] : [fresh.content]);
    }
  } finally {
    await harness.cleanup();
  }
}

export async function continuationRaceScenarios() {
  await inputDuringStartup("steer");
  await inputDuringStartup("followUp");
  await editDuringStartup();
  await abortBeforeRequest();
  await cancelledDelivery("agent_settled");
  await cancelledDelivery("message_start");
  await competingCustomRun();
  console.log("continuation races: cancellation, competing custom work, and later provider context verified");
}
