import assert from "node:assert/strict";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { test } from "vitest";
import { inspectSummary } from "../src/inspect-view.js";

const theme = { fg: (_role: string, text: string) => text } as unknown as Theme;

function render(payload: Record<string, unknown>, width: number, expanded = false) {
  const lines = inspectSummary(theme, payload, expanded).flatMap((child) => child.render(width));
  for (const line of lines) assert.ok(visibleWidth(line) <= width, line);
  return stripTerminalSequences(lines.join("\n"));
}

test.each([40, 80])("Inspect at %i columns separates hidden states from expired jobs", (width) => {
  const jobs = Array.from({ length: 40 }, (_, i) => ({
    jobId: `job_private_${i}`,
    state: i < 30 ? "completed" : i < 38 ? "running" : "failed",
    task: "private prompt",
    resultSummary: "private summary",
    error: "private error",
  }));
  const display = jobs.map(({ jobId }, i) => ({
    jobId,
    label: `Check ${i}`,
    elapsedMs: i * 1000,
    reason: i === 38 ? "Missing tool" : "private reason",
  }));
  const payload = { jobs, display: { jobs: display.reverse() }, omitted: { jobs: 7 } };
  const text = render(payload, width);
  assert.match(text, /^40 jobs · 2 failed · 8 running/u);
  assert.match(text, /30 completed/u);
  assert.match(text, /Failed +Check 38 +· Missing tool/u);
  assert.match(text, /Failed +Check 39 +· 39s/u);
  assert.deepEqual(text.match(/Check \d+/gu), ["Check 38", "Check 39", "Check 37", "Check 36", "Check 35"]);
  assert.match(text, /More: 5 running · 30 completed\n7 no longer retained$/u);
  assert.doesNotMatch(text, /private/u);
  assert.doesNotMatch(render(payload, width, true), /Check|More:|private/u);
});

test("Inspect ranks exceptions first and compares queued and running times together", () => {
  const states = ["running", "completed", "partial", "queued", "timed_out", "failed", "running", "cancelled"];
  const jobs = states.map((state, i) => ({ state, jobId: `ref-${i}` }));
  const display = jobs.map(({ jobId }, i) => ({ jobId, label: `Task ${i}`, elapsedMs: (i + 1) * 1000 }));
  const text = render({ jobs, display: { jobs: display } }, 40);
  assert.deepEqual(text.match(/Task \d/gu), ["Task 5", "Task 4", "Task 2", "Task 6", "Task 3"]);
  assert.match(text, /More: 1 running · 1 completed\n +1 cancelled/u);
  for (const state of states) assert.ok(text.includes(` ${state.replace("_", " ")}`));
});

test("historical Inspect uses original ordinals, oldest active and most recently finished jobs", () => {
  const jobs = [
    { state: "completed", finishedAt: 4000 },
    { state: "running", startedAt: 2000 },
    { state: "completed", finishedAt: 8000 },
    { state: "queued", createdAt: 1000 },
  ].map((job, i) => ({ ...job, jobId: `private-${i}`, task: "private", result: "private", label: "private" }));
  const text = render({ jobs }, 40);
  assert.deepEqual(text.match(/Job #\d/gu), ["Job #4", "Job #2", "Job #3", "Job #1"]);
  assert.doesNotMatch(text, /private|More:|undefined/u);
  assert.equal(render({ jobs: [], omitted: { jobs: 2 } }, 40), "No retained jobs.\n2 no longer retained");
});

test("Inspect rejects forged fields and malformed metadata and reserves space for safe reasons", () => {
  const jobs = Array.from({ length: 5 }, (_, i) => ({
    jobId: `job_secret_${i}`,
    state: "failed",
    errorSummary: "secret summary",
    error: "secret error",
  }));
  const entries = ["\u001b[31msecret\n", "job_secret_1", "secret error", 42, "確認".repeat(38)].map((label, i) => ({
    jobId: jobs[i].jobId,
    label,
    reason: i === 4 ? "Model unavailable" : "Unknown model: secret",
    elapsedMs: i === 3 ? -1 : 5000,
  }));
  const payload = { jobs, display: { jobs: [null, [], {}, ...entries] } };
  for (const width of [1, 9, 38, 40, 80]) {
    const text = render(payload, width);
    assert.doesNotMatch(text, /secret|Unknown model|\[object|NaN/u);
    if (width >= 38) {
      assert.deepEqual(text.match(/Job #\d/gu), ["Job #1", "Job #2", "Job #3", "Job #4"]);
      assert.match(text, /確認.*… +· Model unavailable/u);
    }
  }
  for (const display of [null, { jobs: "secret" }, { jobs: [entries[4], entries[4]] }]) {
    assert.equal(render({ jobs, display }, 40), render({ jobs }, 40));
  }
});
