import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import {
  assertContinuations,
  assertRequestsWithOptionalCleanup,
  completionResponse,
  createHarness,
  goalIdFromContext,
  managedRunStatuses,
  modelMessageText,
  persistedGoalStatus,
  waitFor,
  waitForSettlement,
} from "./goal-runtime-harness.mjs";

const objective = "Produce outputs for all 30 experiments.";

function verificationHarness(responses, verify) {
  return createHarness(
    responses,
    {},
    undefined,
    { rpc: { enabled: true } },
    {},
    { runId: crypto.randomUUID(), objective },
    (pi) => {
      pi.events.on("pi-goal:verify:v1", (event) => event.provide(verify));
      pi.registerTool({
        name: "sequential_probe",
        label: "Sequential probe",
        description: "Check stale calls after verification failure",
        executionMode: "sequential",
        parameters: Type.Object({}),
        async execute() {
          return { content: [{ type: "text", text: "probe executed" }] };
        },
      });
    },
  );
}

export async function verificationScenarios() {
  const experiments = Array.from({ length: 30 }, (_, i) => i + 1);
  const missingIds = [12, 18, 26];
  const outputs = new Set(experiments.filter((id) => !missingIds.includes(id)));
  const initial = "All 30 experiments produced outputs.";
  const corrected = "Reran experiments 12, 18, 26 and confirmed 30/30 outputs.";
  const checks = [];
  const worker = (context) => {
    const result = context.messages.findLast((m) => m.role === "toolResult" && m.toolName === "goal_complete");
    if (result && modelMessageText(result).includes("27/30 outputs found. Missing experiment outputs: 12, 18, 26.")) {
      for (const id of missingIds) outputs.add(id);
    }
    const evidence = outputs.size === 30 ? corrected : initial;
    return fauxAssistantMessage(fauxToolCall("goal_complete", { goal_id: goalIdFromContext(context), evidence }));
  };
  const harness = await verificationHarness([worker, worker], async (request) => {
    const missing = experiments.filter((id) => !outputs.has(id));
    checks.push({ objective: request.objective, evidence: request.evidence, found: outputs.size });
    return missing.length
      ? {
          verified: false,
          message: `${outputs.size}/30 outputs found. Missing experiment outputs: ${missing.join(", ")}.`,
        }
      : { verified: true, message: "30/30 outputs found." };
  });
  try {
    await waitForSettlement(harness, "verified resubmission");
    assert.deepEqual(checks, [
      { objective, evidence: initial, found: 27 },
      { objective, evidence: corrected, found: 30 },
    ]);
    assert.deepEqual(managedRunStatuses(harness), ["active", "complete"]);
    assert.equal(harness.managedRunEvents.at(-1).summary, corrected);
    assert.equal(harness.requests.length, 2);
    assertContinuations(harness, []);
  } finally {
    await harness.cleanup();
  }

  for (const batch of ["single", "parallel", "sequential"]) {
    for (const queued of ["steer", "followUp", undefined]) {
      await verificationFault(batch, queued);
    }
  }
}

async function verificationFault(batch, queued) {
  let attempts = 0;
  const release = Promise.withResolvers();
  const prompt = "Describe the experiment files.";
  const fault = await verificationHarness(
    [(context) => faultResponse(context, batch), fauxAssistantMessage("File description.")],
    async () => {
      attempts++;
      await release.promise;
      throw new Error("Verifier unavailable");
    },
  );
  try {
    await waitFor(() => attempts > 0, "verification to start");
    if (queued) await fault.session.prompt(prompt, { streamingBehavior: queued });
    release.resolve();
    await waitForSettlement(fault, "verification fault");
    assert.equal(attempts, 1);
    assert.deepEqual(managedRunStatuses(fault), ["active", "paused"]);
    assert.equal(persistedGoalStatus(fault.session), "paused");
    if (batch === "parallel") assert.ok(fault.lifecycleEvents.includes("budget_probe_execute"));
    const delivered = queued && fault.session.pendingMessageCount === 0;
    if (delivered) {
      assertRequestsWithOptionalCleanup(fault, 2);
      assert.ok(fault.requests[1].messages.includes(prompt));
    } else {
      assertRequestsWithOptionalCleanup(fault, 1);
      // Pi may retain a follow-up when the mixed batch is aborted before delivery.
      if (queued) assert.deepEqual(fault.session.getFollowUpMessages(), [prompt]);
    }
    if (batch !== "parallel") assert.equal(fault.requests.length, queued ? 2 : 1);
    if (batch === "sequential") {
      const probe = fault.sdkEvents.find((e) => e.type === "tool_execution_end" && e.toolName === "sequential_probe");
      assert.equal(probe?.isError, true);
      assert.match(modelMessageText(probe.result), /blocked stale/i);
    }
    assertContinuations(fault, [], delivered ? 2 : 1);
  } finally {
    release.resolve();
    await fault.cleanup();
  }
}

function faultResponse(context, batch) {
  if (batch === "single") return completionResponse(context);
  const complete = fauxToolCall("goal_complete", {
    goal_id: goalIdFromContext(context),
    evidence: "Verified all outputs.",
  });
  return fauxAssistantMessage(
    batch === "sequential"
      ? [complete, fauxToolCall("sequential_probe", {})]
      : [fauxToolCall("budget_probe", {}), complete],
  );
}
