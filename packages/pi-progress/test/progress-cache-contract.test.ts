import assert from "node:assert/strict";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import {
  createContext,
  createHarness,
  progressToolCallMessage,
  progressToolResultMessage,
  setProgress,
} from "./progress-harness.js";

const steps = [{ text: "deploy — approval", status: "blocked" as const }];
const details = { version: 5, steps };

for (const retained of [false, true]) {
  test(`progress leaves the summary and retained messages intact (retained update: ${retained})`, async () => {
    const manager = SessionManager.inMemory();
    const call = manager.appendMessage(progressToolCallMessage(steps));
    manager.appendMessage(progressToolResultMessage(details));
    manager.appendCompaction("Earlier work", retained ? call : null, 100);
    const summary = manager.buildSessionContext().messages.find((message) => message.role === "compactionSummary");
    assert.ok(summary);
    manager.appendCustomEntry("progress-restored-context-boundary", {
      version: 1,
      summaryEpoch: JSON.stringify([summary]),
      content:
        '[PI PROGRESS STATUS v5]\nCurrent progress steps as JSON data:\n{"steps":[{"text":"stale","status":"pending"}]}',
    });
    manager.appendMessage({ role: "user", content: "continue", timestamp: 0 });
    const current = createContext({ branch: manager.getBranch() });
    const harness = createHarness();
    await harness.emit("session_start", current.ctx);
    const messages = manager.buildSessionContext().messages;
    assert.equal(
      messages.some((message) => message.role === "toolResult"),
      retained,
    );
    const before = structuredClone(messages);
    assert.equal(await harness.context(messages, current.ctx), messages);
    assert.deepEqual(await harness.getProgress(current.ctx), { steps });
    await setProgress(harness, current.ctx, [{ text: "next", status: "pending" }]);
    assert.equal(await harness.context(messages, current.ctx), messages);
    await setProgress(harness, current.ctx, []);
    assert.equal(await harness.context(messages, current.ctx), messages);
    assert.deepEqual(messages, before);
    assert.deepEqual(harness.entries, []);
    await harness.emit("session_shutdown", current.ctx);
  });
}
