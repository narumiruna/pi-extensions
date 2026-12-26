import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import {
  assertContinuations,
  assertRequestsWithOptionalCleanup,
  completionResponse,
  createReportHarness,
  modelMessageText,
  persistedGoalStatus,
  providerError,
  waitForSettlement,
} from "./goal-runtime-harness.mjs";

async function replacementDuringStartup() {
  const restored = [];
  let replaced = false;
  const h = await createReportHarness(
    [completionResponse, completionResponse, fauxAssistantMessage("New Goal report.")],
    undefined,
    (pi) => {
      pi.on("before_agent_start", async (event) => {
        if (event.message?.customType !== "goal-summary" || replaced) return;
        replaced = true;
        await h.session.prompt("/goal New objective");
      });
    },
  );
  try {
    await h.session.bindExtensions({
      mode: "tui",
      abortHandler: () => {
        const { steering, followUp } = h.session.clearQueue();
        restored.push(...steering, ...followUp);
        void h.session.abort();
      },
    });
    await h.session.prompt("/goal Original objective");
    await waitForSettlement(h, "replacement during report startup");
    assert.equal(restored.length, 0, "Pi must not return the new Goal to the editor");
    const requests = h.requests.map((request) => request.messages);
    assert.equal(requests.length, 3);
    assertContinuations(h, [], 2);
    assert.ok(!requests[1].some((text) => text.includes("<report_template>")));
    assert.equal(
      requests[1].filter((text) => text.startsWith("Goal mode is active.") && text.includes("New objective")).length,
      1,
    );
    assert.ok(requests[2].some((text) => text.includes("<completed_objective>New objective</completed_objective>")));
    assert.equal(persistedGoalStatus(h.session), null);
  } finally {
    await h.cleanup();
  }
}

async function attachmentDuringStartup() {
  const probe = () => fauxAssistantMessage(fauxToolCall("budget_probe", {}));
  const h = await createReportHarness(
    [completionResponse, probe, probe, fauxAssistantMessage("Probe complete.")],
    undefined,
    (pi) => {
      pi.on("before_agent_start", (event) => {
        if (event.message?.customType !== "goal-summary") return;
        const message = { customType: "probe-request", content: "Run the probe.", display: false };
        pi.sendMessage({ ...message, content: "Run a new task." }, { triggerTurn: true, deliverAs: "followUp" });
        return { message };
      });
    },
  );
  try {
    await h.session.prompt("/goal Finish before custom input");
    await waitForSettlement(h, "custom message during report startup");
    assert.equal(h.faux.state.callCount, 4);
    assertContinuations(h, []);
    const [, report, followUp] = h.requests;
    assert.ok(report.messages.includes("Run the probe."));
    assert.ok(report.messages.some((text) => text.includes("<report_template>")));
    assert.ok(!report.messages.includes("Run a new task."));
    assert.ok(followUp.messages.includes("Run a new task."));
    assert.ok(!followUp.messages.some((text) => text.includes("<report_template>")));
    assert.deepEqual(
      h.session.messages.filter((message) => message.toolName === "budget_probe").map((message) => message.isError),
      [true, false],
    );
    assert.equal(persistedGoalStatus(h.session), null);
  } finally {
    await h.cleanup();
  }
}

export async function finalReportScenario() {
  await replacementDuringStartup();
  await attachmentDuringStartup();
  const template = (await readFile(new URL("../../templates/summary.md", import.meta.url), "utf8"))
    .replace(/\r\n/g, "\n")
    .trimEnd();
  const report = "## Outcome\n\nRuntime smoke completed and verified.";
  const harness = await createReportHarness([
    fauxAssistantMessage("First pass unfinished."),
    completionResponse,
    fauxAssistantMessage(report),
    fauxAssistantMessage("Ordinary response."),
  ]);
  try {
    await harness.session.prompt("/goal Verify the final report flow");
    await waitForSettlement(harness, "final report");
    const { requests } = harness;
    assert.equal(requests.length, 3);
    const [continuation] = assertContinuations(harness, [2]);
    assert.ok(!requests[0].messages.join("\n").includes(template));
    assert.ok(!requests[1].messages.join("\n").includes(template));
    assert.ok(requests[2].messages.at(-1).includes(template));
    const messages = harness.session.messages;
    const result = messages.findIndex((m) => m.role === "toolResult" && m.toolName === "goal_complete");
    const inactive = messages.findIndex((m) => m.role === "custom" && m.details?.state === "inactive");
    const prompt = messages.findIndex((m) => m.role === "custom" && m.customType === "goal-summary");
    assert.ok(result >= 0 && result < inactive && inactive < prompt);
    assert.equal(messages[prompt].display, false);
    assert.equal(messages.at(-1).role, "assistant");
    assert.equal(modelMessageText(messages.at(-1)), report);
    assert.equal(persistedGoalStatus(harness.session), null);
    await harness.session.prompt("What next?");
    assert.equal(requests.length, 4);
    assertContinuations(harness, [2], 2);
    assert.ok(!requests[3].messages.join("\n").includes(template));
    assert.ok(requests[3].messages.includes(report));
    assert.ok(requests[3].messages.includes(continuation.content), "keep the delivered prompt in the cached prefix");
  } finally {
    await harness.cleanup();
  }

  for (const [name, response, settings] of [
    ["tool blocked", fauxAssistantMessage(fauxToolCall("budget_probe", {}))],
    ["failed", providerError("Invalid request")],
    ["disabled", undefined, { finalReport: { enabled: false } }],
    ["legacy opt-out", undefined, { completionSummary: { enabled: false } }],
  ]) {
    const probe = fauxAssistantMessage(fauxToolCall("budget_probe", {}));
    const h = await createReportHarness(
      [completionResponse, ...(response ? [response] : []), probe, fauxAssistantMessage("OK")],
      settings,
    );
    try {
      await h.session.prompt(`/goal Final report scenario: ${name}`);
      await waitForSettlement(h, name);
      assert.equal(h.faux.state.callCount, response ? 2 : 1, name);
      assert.equal(persistedGoalStatus(h.session), null);
      assert.ok(!h.lifecycleEvents.includes("budget_probe_execute"));
      await h.session.prompt("Run a normal probe");
      assert.ok(h.lifecycleEvents.includes("budget_probe_execute"));
    } finally {
      await h.cleanup();
    }
  }
  for (const call of [fauxToolCall("unknown_tool", {}), fauxToolCall("goal_wait", {})]) {
    const h = await createReportHarness([
      completionResponse,
      fauxAssistantMessage(call),
      fauxAssistantMessage("Synthetic cleanup."),
    ]);
    try {
      await h.session.prompt("/goal Block invalid report tool loops");
      await waitForSettlement(h, "invalid report tool");
      assertRequestsWithOptionalCleanup(h, 2);
      assert.equal(persistedGoalStatus(h.session), null);
    } finally {
      await h.cleanup();
    }
  }
  console.log("final report: generated template, assistant response, tool guard, failure, and opt-out passed");
}
