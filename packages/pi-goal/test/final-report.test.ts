import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import type { VerificationEvent, VerificationHook } from "../src/verification.js";
import {
  GOAL_SETTINGS_DIRECTORY,
  lastGoalStatus,
  nonGoalContractSentMessages,
  requireGoalTool,
  requireLastGoal,
  settingsPath,
  startGoalForTest,
} from "./support/goal-fixture.js";

const template = readFileSync(new URL("../templates/summary.md", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n")
  .trimEnd();

async function finish(
  options: { settings?: object; overrides?: Record<string, unknown>; reject?: boolean; verify?: VerificationHook } = {},
) {
  const file = settingsPath("completion.json");
  writeFileSync(file, JSON.stringify(options.settings ?? {}));
  const { mock, ctx, notifications } = await startGoalForTest(options.overrides, "Verify <example>", file);
  const emit = (name: string, event: object = {}) => mock.events.get(name)?.[0]?.(event, ctx);
  const goalId = requireLastGoal(mock).id;
  const verify = options.verify;
  if (verify) mock.eventBus.on("pi-goal:verify:v1", (data) => (data as VerificationEvent).provide(verify));
  const result = await requireGoalTool(mock, "goal_complete").execute(
    "done",
    { goal_id: options.reject ? "stale" : goalId, evidence: "Verified A & B." },
    new AbortController().signal,
    undefined,
    ctx,
  );
  const turn = {
    message: { role: "assistant" },
    toolResults: [{ ...result, toolCallId: "done", toolName: "goal_complete", isError: false }],
  };
  const reports = () => nonGoalContractSentMessages(mock);
  const settle = (aborted = false) => emit("agent_settled", { aborted });
  return { ctx, mock, notifications, result, turn, emit, settle, reports };
}

test.each([true, false])(
  "the final report uses the worker's evidence only after approval (verified: %s)",
  async (verified) => {
    const f = await finish({ verify: async () => ({ verified, message: "Verifier message." }) });
    f.emit("turn_end", f.turn);
    f.emit("agent_end", { messages: [] });
    f.settle();
    const reports = f
      .reports()
      .filter(({ message }) => (message as { customType: string }).customType === "goal-summary");
    assert.equal(reports.length, verified ? 1 : 0);
    if (verified) {
      const { content } = reports[0].message as { content: string };
      assert.match(content, /Verified A &amp; B\./);
      assert.doesNotMatch(content, /Verifier message/);
    }
  },
);

test("a bare completion schedules one hidden request after the real result, without touching the active contract", async () => {
  const f = await finish();
  assert.equal(f.result.terminate, true);
  assert.equal(lastGoalStatus(f.mock), null);
  assert.ok(!f.mock.sentUserMessages[0]?.text.includes("report_template"));
  f.emit("turn_end", f.turn);
  f.emit("agent_end", { messages: [] });
  assert.deepEqual(f.reports(), []);
  f.settle();
  const [report] = f.reports();
  assert.ok(report);
  assert.deepEqual(report.options, { triggerTurn: true });
  const message = report.message as { customType: string; content: string; display: boolean };
  assert.equal(message.customType, "goal-summary");
  assert.equal(message.display, false);
  assert.match(message.content, /Verify &lt;example&gt;/);
  assert.match(message.content, /<completion_evidence>Verified A &amp; B\.<\/completion_evidence>/);
  assert.match(message.content, /never invent results or treat the worker's statement alone as verification/i);
  assert.ok(message.content.includes(`<report_template>\n${template}\n</report_template>`));
  assert.deepEqual(template.match(/^## .+$/gm), [
    "## Goal",
    "## Outcome",
    "## Changes",
    "## Verification",
    "## Notes (optional)",
  ]);
  f.emit("message_start", { message: { role: "custom", ...message } });
  for (const toolName of ["read", "goal_complete", "codemode"]) {
    assert.deepEqual(f.emit("tool_call", { toolName }), {
      block: true,
      terminate: true,
      reason: "Goal final reports cannot run tools.",
    });
  }
  f.settle(true);
  f.settle();
  assert.equal(f.reports().length, 1);
  assert.equal(f.emit("tool_call", { toolName: "read" }), undefined);
});

test.each(["absolute", "relative", "home"])("a custom %s template replaces only the report layout", async (kind) => {
  const path = settingsPath("layout.md");
  writeFileSync(path, "## Custom\r\n\r\n{{ Result }}\r\n");
  const template = kind === "relative" ? "layout.md" : kind === "home" ? "~/layout.md" : path;
  const f = await finish({ settings: { finalReport: { template } } });
  f.emit("turn_end", f.turn);
  try {
    if (kind === "home") vi.stubEnv(process.platform === "win32" ? "USERPROFILE" : "HOME", GOAL_SETTINGS_DIRECTORY);
    f.settle();
  } finally {
    vi.unstubAllEnvs();
  }
  const message = f.reports()[0]?.message as { content: string };
  assert.match(message.content, /Do not call tools/);
  assert.match(message.content, /<report_template>\n## Custom\n\n\{\{ Result \}\}\n<\/report_template>/);
  assert.doesNotMatch(message.content, /## Verification/);
});

test.each(["missing.md", "empty.md", "."])("unusable template %s warns once and falls back", async (path) => {
  writeFileSync(settingsPath("empty.md"), "  \n");
  const f = await finish({ settings: { finalReport: { template: path } } });
  f.emit("turn_end", f.turn);
  f.settle();
  assert.equal(f.notifications.filter((n) => n.level === "warning" && n.message.includes("template")).length, 1);
  const message = f.reports()[0]?.message as { content: string };
  assert.ok(message.content.includes(template));
});

test.each([
  "disabled",
  "rejected",
  "no result",
  "wrong call",
  "error",
  "abort",
  "compaction cancelled",
  "busy",
  "queued",
  "input",
  "follow-up",
  "reload",
  "shutdown",
  "replacement",
])("does not schedule a late final report after %s", async (kind) => {
  const f = await finish({
    settings: { finalReport: { enabled: kind !== "disabled", template: "missing.md" } },
    overrides: { isIdle: () => kind !== "busy", hasPendingMessages: () => kind === "queued" },
    reject: kind === "rejected",
  });
  const [result] = f.turn.toolResults;
  assert.ok(result);
  if (kind === "wrong call") result.toolCallId = "unrelated";
  if (kind === "error") result.isError = true;
  if (kind !== "no result") f.emit("turn_end", f.turn);
  if (kind === "compaction cancelled") f.emit("session_compact_failed", { aborted: true });
  if (kind === "input") f.emit("input", { text: "do something else", source: "interactive" });
  if (kind === "follow-up") f.emit("message_start", { message: { role: "user", content: "new input" } });
  if (kind === "shutdown" || kind === "reload") f.emit("session_shutdown");
  if (kind === "reload") await f.emit("session_start", { reason: "reload" });
  if (kind === "replacement") await f.mock.commands.get("goal")?.handler("Another goal", f.ctx);
  f.settle(kind === "abort");
  f.settle();
  assert.deepEqual(f.reports(), []);
  assert.ok(!f.notifications.some((n) => n.message.includes("template")));
  if (kind === "replacement") assert.equal(requireLastGoal(f.mock).text, "Another goal");
});

test("a new request during the fallback warning cancels dispatch", async () => {
  const f = await finish({ settings: { finalReport: { template: "missing.md" } } });
  f.emit("turn_end", f.turn);
  vi.spyOn((f.ctx as ExtensionContext).ui, "notify").mockImplementationOnce(() => {
    f.emit("input", { text: "cancel the report", source: "interactive" });
  });
  f.settle();
  assert.deepEqual(f.reports(), []);
});

test("a deferred report superseded by a new Goal cannot claim its tools or context", async () => {
  let aborts = 0;
  const f = await finish({ overrides: { abort: () => aborts++ } });
  f.emit("turn_end", f.turn);
  f.settle();
  const dispatch = f.reports()[0];
  assert.ok(dispatch);
  await f.mock.commands.get("goal")?.handler("Work on something else", f.ctx);
  const message = { role: "custom", ...(dispatch.message as object) };
  f.emit("message_start", { message });
  assert.equal(aborts, 0);
  assert.equal(f.emit("tool_call", { toolName: "read" }), undefined);
  const context = f.emit("context", { messages: [message] }) as { messages: unknown[] };
  assert.equal(aborts, 1);
  assert.ok(!context.messages.includes(message));
  f.emit("agent_end", { messages: [{ role: "assistant", stopReason: "aborted" }] });
  f.settle(true);
  assert.equal(requireLastGoal(f.mock).text, "Work on something else");
  assert.equal(lastGoalStatus(f.mock), "active");
});

test("a later turn in a mixed tool batch does not erase an accepted completion", async () => {
  const f = await finish();
  f.emit("turn_end", { ...f.turn, toolResults: [...f.turn.toolResults, { toolName: "other" }] });
  f.emit("turn_end", { message: { role: "assistant" }, toolResults: [] });
  f.settle();
  assert.equal(f.reports().length, 1);
});

test("a custom follow-up after the report can use tools, but a prompt attachment cannot", async () => {
  const f = await finish();
  f.emit("turn_end", f.turn);
  f.settle();
  const dispatch = f.reports()[0];
  assert.ok(dispatch);
  const message = { role: "custom", ...(dispatch.message as object) };
  f.emit("message_start", { message });
  f.emit("message_start", { message: { role: "custom", customType: "prompt-attachment" } });
  assert.ok(f.emit("tool_call", { toolName: "read" }));
  f.emit("turn_end", { message: { role: "assistant" }, toolResults: [] });
  f.emit("message_start", { message: { role: "custom", customType: "next-request" } });
  assert.equal(f.emit("tool_call", { toolName: "read" }), undefined);
  const context = f.emit("context", { messages: [message] }) as { messages: unknown[] };
  assert.ok(!context.messages.includes(message));
});

test("failed delivery never retries or changes the completed Goal", async () => {
  const f = await finish();
  f.emit("turn_end", f.turn);
  const send = vi.spyOn(f.mock.rawPi, "sendMessage").mockImplementation(() => {
    throw new Error("unavailable");
  });
  f.settle();
  f.settle();
  assert.equal(send.mock.calls.length, 1);
  assert.match(f.notifications.at(-1)?.message ?? "", /Goal final report failed: unavailable/);
  assert.equal(lastGoalStatus(f.mock), null);
  assert.equal(f.emit("tool_call", { toolName: "read" }), undefined);
});
