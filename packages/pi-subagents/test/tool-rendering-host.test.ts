import assert from "node:assert/strict";
import { type AgentTool, runToolCall } from "@earendil-works/pi-agent-core";
import type { ToolCall } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import {
  convertToLlm,
  initTheme,
  type Theme,
  type ToolDefinition,
  ToolExecutionComponent,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { type SubagentToolAction, subagentToolRenderers } from "../src/tool-renderers.js";
import { registerSubagentTools } from "../src/tools.js";

initTheme("dark", false);

const theme = {
  fg: (_role: string, text: string) => text,
  bold: (text: string) => text,
} as unknown as Theme;
const ui = { requestRender() {} } as TUI;
const fixtures: { action: SubagentToolAction; args: ToolCall["arguments"]; pending: string }[] = [
  {
    action: "spawn",
    args: { task: "Review parser tests", tools: ["read"], timeout: 123 },
    pending: "Starting subagent…",
  },
  { action: "inspect", args: {}, pending: "Inspecting jobs…" },
  { action: "cancel", args: { jobId: "job_a" }, pending: "Cancelling job…" },
  { action: "wait", args: { jobId: "job_a", timeout: 123 }, pending: "Waiting for job or subagent message…" },
  { action: "send", args: { recipient: "job_a", message: "Check empty input" }, pending: "Sending message…" },
];

type HtmlRenderer = {
  renderCall(id: string, name: string, args: ToolCall["arguments"]): string | undefined;
  renderResult(
    id: string,
    name: string,
    content: { type: "text"; text: string }[],
    details: unknown,
    isError: boolean,
  ): { collapsed?: string; expanded: string } | undefined;
};

async function htmlRenderer(action: SubagentToolAction): Promise<HtmlRenderer> {
  // Resolve the installed host implementation without relying on an unexported package subpath.
  const moduleUrl = new URL(
    "./core/export-html/tool-renderer.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  );
  const { createToolHtmlRenderer } = await import(moduleUrl.href);
  return createToolHtmlRenderer({
    getToolRenderers: () => subagentToolRenderers(action),
    theme,
    cwd: process.cwd(),
    width: 60,
  }) as HtmlRenderer;
}

for (const { action, args } of [
  ...fixtures,
  { action: "send" as const, args: { requestId: "req_reply", message: "Use the current schema" } },
]) {
  const label = action === "send" && "requestId" in args ? "send reply" : action;
  for (const isError of [false, true]) {
    test(`HTML ${label} retains complete arguments when isError=${isError}`, async () => {
      const input = {
        ...args,
        ...(action === "spawn"
          ? { task: `${"Long task. ".repeat(20)}\n  TASK_TAIL`, model: "model_override", skills: ["/trusted/skill"] }
          : action === "send"
            ? { message: `${"Long message. ".repeat(20)}\n  MESSAGE_TAIL` }
            : {}),
      };
      const before = JSON.stringify(input);
      const renderer = await htmlRenderer(action);
      const header = renderer.renderCall("html_call", `subagent_${action}`, input);
      assert.ok(header);
      assert.doesNotMatch(header, /TASK_TAIL|MESSAGE_TAIL|Starting subagent|Waiting for job/u);
      const payload =
        action === "inspect"
          ? { jobs: [], omitted: { jobs: 0 } }
          : action === "send"
            ? { requestId: "req_a", accepted: true, duplicate: false }
            : { jobId: "job_a", state: "completed" };
      const output = renderer.renderResult(
        "html_call",
        `subagent_${action}`,
        [{ type: "text", text: isError ? "Operation failed" : JSON.stringify(payload) }],
        isError
          ? undefined
          : label === "send reply"
            ? { ...payload, display: { label: "Review schema", question: "Checking compatibility." } }
            : payload,
        isError,
      );
      assert.ok(output);
      const expanded = output.expanded;
      for (const [key, value] of Object.entries(input)) {
        assert.ok(expanded.includes(`${key}:`), `${key} must remain inspectable in the exported result`);
        if (typeof value === "string") assert.ok(expanded.includes(value.split("\n").at(-1) ?? value));
      }
      if (action === "spawn" || action === "wait") {
        assert.ok(expanded.includes("timeout:"));
        assert.ok(expanded.includes(">123<"));
      }
      if (action === "spawn") {
        assert.match(expanded, /model_override/u);
        assert.match(expanded, /\/trusted\/skill/u);
        assert.match(expanded, /read/u);
      }
      if (action === "send" && !isError) {
        const status = label === "send reply" ? "Reply accepted" : "Message accepted";
        assert.ok(output.collapsed);
        assert.ok(output.collapsed.includes(status));
        assert.doesNotMatch(output.collapsed, /→|req_a|req_reply|job_a|[QA]: /u);
        assert.ok(expanded.includes(`Main → Subagent · ${status}`));
        assert.equal(expanded.split("message:").length, 2);
        assert.equal(expanded.split("req_a").length, 2);
        if (label === "send reply") {
          assert.equal((header + output.collapsed).split("Review schema").length, 2);
          assert.match(output.collapsed, /│ Checking compatibility\./u);
          assert.equal(expanded.split("req_reply").length, 2);
          assert.doesNotMatch(expanded, /Checking compatibility/u);
        }
      }
      if (isError) assert.match(expanded, /Operation failed/u);
      assert.equal(JSON.stringify(input), before);
    });
  }
}

test.each(["wait", "cancel", "send"] as const)(
  "collapsed HTML %s retains the label when the header is already serialized",
  async (action) => {
    const renderer = await htmlRenderer(action);
    const input: ToolCall["arguments"] =
      action === "send" ? { recipient: "job_html", message: "Report findings" } : { jobId: "job_html" };
    const payload =
      action === "send" ? { requestId: "req_html", accepted: true } : { jobId: "job_html", state: "completed" };
    const header = renderer.renderCall("html_call", `subagent_${action}`, input);
    const result = renderer.renderResult(
      "html_call",
      `subagent_${action}`,
      [{ type: "text", text: JSON.stringify(payload) }],
      { ...payload, display: { label: "Review retries" } },
      false,
    );
    assert.ok(header && result?.collapsed);
    const collapsed = header + result.collapsed;
    assert.equal(collapsed.split("Review retries").length, 2);
    assert.doesNotMatch(collapsed, /job_html|req_html/u);
    assert.match(result.expanded, /job_html/u);
  },
);

test.each(["spawn", "send"] as const)("HTML %s arguments retain escaped markup", async (action) => {
  const field = action === "spawn" ? "task" : "message";
  const markup = "<script>alert(1)</script>";
  const input: ToolCall["arguments"] = { [field]: markup };
  const renderer = await htmlRenderer(action);
  renderer.renderCall("markup", `subagent_${action}`, input);
  const payload =
    action === "spawn" ? { jobId: "job_a", state: "queued" } : { requestId: "req_a", accepted: true, duplicate: false };
  const output = renderer.renderResult(
    "markup",
    `subagent_${action}`,
    [{ type: "text", text: JSON.stringify(payload) }],
    payload,
    false,
  );
  assert.ok(output);
  assert.ok(output.expanded.includes("&lt;script&gt;"));
  assert.ok(output.expanded.includes("&lt;/script&gt;"));
  assert.ok(!output.expanded.includes("<script>"));
  assert.equal(input[field], markup);
});

for (const { action, args, pending } of fixtures) {
  test(`${action} execution reaches Pi's pending renderer and settles without duplicate arguments`, async () => {
    const mock = createMockPi();
    const registered = registerSubagentTools(mock.pi);
    const { runtime } = registered;
    vi.spyOn(runtime, "start").mockReturnValue({ jobId: "job_a", state: "queued" });
    vi.spyOn(runtime, "inspectJobs").mockReturnValue({ jobs: [], omitted: 0 });
    vi.spyOn(runtime, "cancel").mockResolvedValue({ jobId: "job_a", state: "cancelled" });
    vi.spyOn(runtime, "wait").mockResolvedValue({ jobId: "job_a", state: "completed", timedOut: false });
    vi.spyOn(runtime, "sendToJob").mockResolvedValue({ requestId: "req_a", accepted: true, duplicate: false });
    const definition = (mock.tools as unknown as ToolDefinition[]).find((tool) => tool.name === `subagent_${action}`);
    assert.ok(definition);
    const ctx = createMockContext({
      model: { provider: "test", id: "test-model" },
      modelRegistry: {
        getRegisteredProviderIds: () => [],
        getProviderAuthStatus: () => ({ source: "env" }),
      },
    }).ctx;
    const row = new ToolExecutionComponent(
      definition.name,
      "execution",
      args,
      undefined,
      definition,
      ui,
      process.cwd(),
    );
    row.setArgsComplete();
    const beforeExecution = stripTerminalSequences(row.render(100).join("\n"));
    row.markExecutionStarted();
    const snapshots: string[] = [];
    const tool: AgentTool = {
      ...definition,
      execute: (id, input, signal, onUpdate) => definition.execute(id, input, signal, onUpdate, ctx),
    };
    const call = { type: "toolCall" as const, id: "execution", name: definition.name, arguments: args };
    const message = { ...fauxAssistantMessage(""), content: [call] };
    try {
      await registered.startSession();
      const outcome = await runToolCall(call, {
        tools: [tool],
        assistantMessage: message,
        context: { messages: [message], tools: [tool] },
        onUpdate(update) {
          row.updateResult({ ...update, isError: false }, true);
          snapshots.push(stripTerminalSequences(row.render(100).join("\n")));
        },
      });
      assert.equal(outcome.isError, false);
      assert.ok(!JSON.stringify(outcome.result).includes(pending), "progress must not enter the final tool result");
      assert.ok(!beforeExecution.includes(pending));
      assert.equal(snapshots.length, 1);
      assert.ok(snapshots[0]?.includes(pending));
      assert.doesNotMatch(snapshots[0] ?? "", /to expand/u);
      const stored = {
        role: "toolResult" as const,
        toolCallId: call.id,
        toolName: definition.name,
        ...outcome.result,
        isError: outcome.isError,
        timestamp: 0,
      };
      const modelBefore = JSON.stringify(convertToLlm([message, stored]));
      row.updateResult({ ...outcome.result, isError: outcome.isError });
      row.setExpanded(true);
      const expanded = stripTerminalSequences(row.render(100).join("\n"));
      assert.ok(!expanded.includes(pending));
      for (const key of Object.keys(args)) {
        assert.equal(expanded.split(`${key}:`).length - 1, 1, `${key} must appear in exactly one argument block`);
      }
      for (const width of [3, 4, 8, 20, 80]) {
        for (const line of row.render(width)) assert.ok(visibleWidth(line) <= width);
      }
      assert.equal(JSON.stringify(convertToLlm([message, stored])), modelBefore);
    } finally {
      await registered.shutdown();
      vi.restoreAllMocks();
    }
  });
}

test("Pi renders one Send heading and one quoted line, then expands the arguments and receipt", () => {
  const args = { requestId: "req_reply", message: "Check the timeouts. ".repeat(12) };
  const row = new ToolExecutionComponent(
    "subagent_send",
    "execution",
    args,
    undefined,
    subagentToolRenderers("send"),
    ui,
    process.cwd(),
  );
  row.setArgsComplete();
  row.markExecutionStarted();
  const display = {
    label: "Review retry logic and timeout handling (2)",
    labelIndex: 2,
    question: "Progress. ".repeat(12),
  };
  const payload = { requestId: "req_reply", accepted: true, duplicate: false };
  row.updateResult({
    content: [{ type: "text", text: JSON.stringify(payload) }],
    details: { ...payload, display },
    isError: false,
  });
  for (const width of [44, 71, 72, 88]) {
    const lines = row
      .render(width)
      .map((line) => stripTerminalSequences(line).trim())
      .filter(Boolean);
    assert.match(lines[0], /^Subagent · Send · Review.* \(2\)$/u);
    assert.equal(lines[1], "Reply accepted");
    assert.match(lines[2], /^│ Progress\..*…$/u);
    assert.match(lines[3], /^Check the timeouts\./u);
    assert.match(lines[width < 72 ? 4 : 3], /…$/u);
    assert.doesNotMatch(lines.join("\n"), /req_reply|→|Task ·/u);
  }
  row.setExpanded(true);
  const expanded = stripTerminalSequences(row.render(88).join("\n"));
  assert.equal(expanded.split("requestId: req_reply").length, 2);
  assert.equal(expanded.split("message:").length, 2);
  assert.equal(expanded.split('"requestId": "req_reply"').length, 2);
  assert.match(expanded, /Main → Subagent · Reply accepted/u);
  assert.doesNotMatch(expanded, /Progress\.|to expand/u);
});

test("Pi shows the saved task label during and after Wait, without exposing the job ID until expanded", () => {
  const jobId = "job_native_42";
  const label = "驗證重試功能與預設的最大重試次數 (2)";
  const row = new ToolExecutionComponent(
    "subagent_wait",
    "execution",
    { jobId, timeout: 30 },
    undefined,
    subagentToolRenderers("wait"),
    ui,
    process.cwd(),
  );
  row.setArgsComplete();
  row.markExecutionStarted();
  for (const partial of [true, false]) {
    const payload = { jobId, state: "running", timedOut: true };
    row.updateResult(
      {
        content: [{ type: "text", text: partial ? "Waiting" : JSON.stringify(payload) }],
        details: { ...payload, display: { label, labelIndex: 2, waitedMs: 30_000, elapsedMs: 72_000 } },
        isError: false,
      },
      partial,
    );
    for (const width of [40, 80]) {
      const lines = row.render(width);
      for (const line of lines) assert.ok(visibleWidth(line) <= width);
      const text = stripTerminalSequences(lines.join("\n"));
      assert.match(text, /Wait · 驗證.*\(2\)/u);
      assert.equal(text.split("驗證").length, 2);
      if (width === 40) assert.match(text, /… \(2\)/u);
      else assert.ok(text.includes(label));
      assert.doesNotMatch(text, /job_native|elapsedMs|waitedMs/u);
      if (partial) assert.match(text, /Waiting for job/u);
      else {
        assert.match(text, /Still running · wait timed out/u);
        assert.match(text, /Waited 30s · job age 1m 12s/u);
      }
    }
  }
  row.setExpanded(true);
  const expanded = stripTerminalSequences(row.render(80).join("\n"));
  assert.match(expanded, /jobId: job_native_42/u);
  assert.match(expanded, /"jobId": "job_native_42"/u);
  assert.doesNotMatch(expanded, /"display"|elapsedMs|waitedMs/u);
});

for (const error of [new Error("Wait failed"), new DOMException("Wait cancelled", "AbortError")]) {
  test(`wait replaces pending output after ${error.name}`, async () => {
    const mock = createMockPi();
    const registered = registerSubagentTools(mock.pi);
    vi.spyOn(registered.runtime, "wait").mockRejectedValue(error);
    const definition = (mock.tools as unknown as ToolDefinition[]).find((tool) => tool.name === "subagent_wait");
    assert.ok(definition);
    const row = new ToolExecutionComponent(
      definition.name,
      "wait",
      { jobId: "job_a" },
      undefined,
      definition,
      ui,
      process.cwd(),
    );
    const pending: string[] = [];
    row.markExecutionStarted();
    try {
      await assert.rejects(
        definition.execute(
          "wait",
          { jobId: "job_a" },
          undefined,
          (update) => {
            row.updateResult({ ...update, isError: false }, true);
            pending.push(stripTerminalSequences(row.render(100).join("\n")));
          },
          createMockContext().ctx,
        ),
        error,
      );
      assert.equal(pending.length, 1);
      assert.match(pending[0] ?? "", /Waiting for job or subagent message/u);
      row.updateResult({ content: [{ type: "text", text: error.message }], details: undefined, isError: true });
      const output = stripTerminalSequences(row.render(100).join("\n"));
      assert.match(output, /Wait failed/u);
      assert.ok(output.includes(error.message));
      assert.doesNotMatch(output, /Waiting for job/u);
    } finally {
      await registered.shutdown();
      vi.restoreAllMocks();
    }
  });
}
