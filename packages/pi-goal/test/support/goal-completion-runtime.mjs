import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import {
  completionResponse,
  createSummaryHarness,
  modelMessageText,
  persistedGoalStatus,
  providerError,
  waitForSettlement,
} from "./goal-runtime-harness.mjs";

export async function completionSummaryScenario() {
  const template = (await readFile(new URL("../../templates/summary.md", import.meta.url), "utf8"))
    .replace(/\r\n/g, "\n")
    .trimEnd();
  const requests = [];
  const report = "## Outcome\n\nRuntime smoke completed and verified.";
  const responses = [completionResponse, fauxAssistantMessage(report), fauxAssistantMessage("Ordinary response.")];
  const harness = await createSummaryHarness(
    responses.map((response) => (context) => {
      requests.push(context.messages.map(modelMessageText));
      return typeof response === "function" ? response(context) : response;
    }),
  );
  try {
    await harness.session.prompt("/goal Verify the summary flow");
    await waitForSettlement(harness, "summary completion");
    assert.equal(requests.length, 2);
    assert.ok(!requests[0].join("\n").includes(template));
    assert.ok(requests[1].at(-1).includes(template));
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
    assert.equal(requests.length, 3);
    assert.ok(!requests[2].join("\n").includes(template));
    assert.ok(requests[2].includes(report));
  } finally {
    await harness.cleanup();
  }

  for (const [name, response, settings] of [
    ["tool blocked", fauxAssistantMessage(fauxToolCall("budget_probe", {}))],
    ["failed", providerError("Invalid request")],
    ["disabled", undefined, { completionSummary: { enabled: false } }],
  ]) {
    const probe = fauxAssistantMessage(fauxToolCall("budget_probe", {}));
    const h = await createSummaryHarness(
      [completionResponse, ...(response ? [response] : []), probe, fauxAssistantMessage("OK")],
      settings,
    );
    try {
      await h.session.prompt(`/goal Summary scenario: ${name}`);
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
    const cleanupSignals = [];
    const h = await createSummaryHarness([
      completionResponse,
      fauxAssistantMessage(call),
      (_context, options) => {
        cleanupSignals.push(options?.signal?.aborted);
        return fauxAssistantMessage("Synthetic cleanup.");
      },
    ]);
    try {
      await h.session.prompt("/goal Block invalid report tool loops");
      await waitForSettlement(h, "invalid report tool");
      assert.ok(h.faux.state.callCount >= 2 && h.faux.state.callCount <= 3);
      assert.ok(
        cleanupSignals.every((aborted) => aborted === true),
        "any cleanup request must inherit abort",
      );
      assert.equal(persistedGoalStatus(h.session), null);
    } finally {
      await h.cleanup();
    }
  }
  console.log("completion summary: generated template, assistant response, tool guard, failure, and opt-out passed");
}
