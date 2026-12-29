import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DefaultPackageManager, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { visibleWidth } from "@earendil-works/pi-tui";
import { Check } from "typebox/value";
import { afterEach, beforeEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { toolSourceId } from "../src/attachment-utils.js";
import { createBrokerClient } from "../src/child-communication-bridge.js";
import { createChildCommunicationExtension } from "../src/child-communication-tools.js";
import { MAX_MESSAGE_BYTES, MAX_MESSAGE_LINES, MessageBroker } from "../src/message-broker.js";
import { MAX_MODEL_TEXT_BYTES, MAX_MODEL_TEXT_LINES } from "../src/model-output.js";
import { MAX_SKILL_SCAN_DEPTH } from "../src/resource-attachments.js";
import { SubagentSettingsStore } from "../src/settings.js";
import subagents, { type SubagentsDependencies } from "../src/subagents.js";
import { type ChildRequest, type ChildResult, SUBAGENT_THINKING_LEVELS } from "../src/types.js";
import { SUBAGENT_WIDGET_KEY } from "../src/widget.js";

interface RegisteredTool {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  parameters: {
    properties?: Record<
      string,
      {
        description?: string;
        maxLength?: number;
        maxItems?: number;
        enum?: string[];
      }
    >;
  };
  prepareArguments?: (args: unknown) => unknown;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: ((value: unknown) => void) | undefined,
    ctx: unknown,
  ) => Promise<{
    content: Array<{ type: string; text: string }>;
    details: Record<string, unknown>;
  }>;
}

type Mock = ReturnType<typeof createMockPi>;
type Context = ReturnType<typeof createMockContext>;

const activeSessions: Array<{ mock: Mock; context: Context }> = [];
const settingsDirectories: string[] = [];

beforeEach(() => {
  delete process.env.PI_SUBAGENT_DEPTH;
});

afterEach(async () => {
  for (const session of activeSessions.splice(0)) {
    await emit(session.mock, "session_shutdown", { reason: "quit" }, session.context.ctx);
  }
  for (const directory of settingsDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
  delete process.env.PI_SUBAGENT_DEPTH;
  vi.restoreAllMocks();
});

test("registers five fixed main-agent tools with stable schemas and explicit limits", async () => {
  const { mock, context } = await setup({ runChild: waitForCancellation });
  assert.ok(mock.messageRenderers.has("pi-subagents-completion"));
  assert.ok(mock.messageRenderers.has("pi-subagents-message"));
  const tools = mock.tools as unknown as RegisteredTool[];
  assert.deepEqual(
    tools.map((candidate) => candidate.name),
    ["subagent_spawn", "subagent_inspect", "subagent_cancel", "subagent_wait", "subagent_send"],
  );
  assert.deepEqual(Object.keys(tools[0]?.parameters.properties ?? {}), [
    "label",
    "task",
    "provider",
    "model",
    "tools",
    "mcpServers",
    "skills",
    "extensions",
    "thinkingLevel",
    "timeout",
  ]);
  assert.equal(Check(tools[0]?.parameters, { task: "No new arguments" }), true);
  assert.equal(tools[0]?.parameters.properties?.label?.maxLength, 80);
  assert.equal(Check(tools[0]?.parameters, { task: "Review", label: "檢".repeat(80) }), true);
  assert.equal(Check(tools[0]?.parameters, { task: "Review", label: "a".repeat(81) }), false);
  assert.equal(Check(tools[0]?.parameters, { task: "Review", title: "Not a label" }), false);
  assert.equal(tools[0]?.parameters.properties?.task?.maxLength, 50 * 1024);
  assert.equal(tools[0]?.parameters.properties?.tools?.maxItems, 64);
  assert.equal(tools[0]?.parameters.properties?.mcpServers?.maxItems, 32);
  assert.equal(Check(tools[0]?.parameters, { task: "Read docs", mcpServers: ["docs-api"] }), true);
  assert.equal(Check(tools[0]?.parameters, { task: "Read docs", mcpServers: ["docs-*"] }), false);
  assert.equal(tools[0]?.parameters.properties?.skills?.maxItems, 16);
  assert.equal(tools[0]?.parameters.properties?.extensions?.maxItems, 16);
  const extensionItem = (
    tools[0]?.parameters.properties?.extensions as {
      items?: { properties?: Record<string, { maxLength?: number; maxItems?: number }> };
    }
  )?.items;
  assert.equal(extensionItem?.properties?.path?.maxLength, 4_096);
  assert.equal(extensionItem?.properties?.tools?.maxItems, 64);
  const toolItem = (tools[0]?.parameters.properties?.tools as { items?: Record<string, unknown> })?.items;
  assert.equal(toolItem?.type, "string");
  assert.equal(toolItem?.maxLength, 128);
  assert.equal(toolItem?.enum, undefined);
  assert.equal(Check(tools[0]?.parameters, { task: "No work tools", tools: [] }), true);
  assert.equal(Check(tools[0]?.parameters, { task: "A new work tool", tools: ["future_tool"] }), true);
  assert.deepEqual(tools[0]?.parameters.properties?.thinkingLevel?.enum, [
    "off",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
  assert.equal(tools[4]?.parameters.properties?.message?.maxLength, MAX_MESSAGE_BYTES);
  assert.equal(tools[4]?.parameters.properties?.recipient?.maxLength, 128);
  assert.equal(tools[4]?.parameters.properties?.requestId?.maxLength, 128);
  assert.deepEqual(Object.keys(tools[1]?.parameters.properties ?? {}), []);
  assert.deepEqual(tools[0]?.prepareArguments?.({ task: "old", timeoutMs: 1_500 }), {
    task: "old",
    timeout: 1.5,
  });
  assert.deepEqual(tools[3]?.prepareArguments?.({ jobId: "job_old", timeoutMs: 30_000 }), {
    jobId: "job_old",
    timeout: 30,
  });
  for (const [candidate, fields] of [
    [tools[0], { task: "legacy" }],
    [tools[3], { jobId: "job_old" }],
  ] as const) {
    assert.deepEqual(candidate?.prepareArguments?.({ ...fields, timeoutMs: 250, timeout: 3 }), {
      ...fields,
      timeout: 3,
    });
    assert.deepEqual(candidate?.prepareArguments?.({ ...fields, timeoutMs: 250, timeout: undefined }), {
      ...fields,
      timeout: 0.25,
    });
    for (const timeoutMs of ["250", null]) {
      const malformedAlias = { ...fields, timeoutMs };
      const preparedMalformed = candidate?.prepareArguments?.(malformedAlias);
      assert.deepEqual(preparedMalformed, malformedAlias);
      assert.equal(Check(candidate?.parameters, preparedMalformed), false);
    }
  }
  assert.match(tools[0]?.description ?? "", /task defines.*explicitly named MCP servers.*trusted local attachments/is);
  for (const candidate of tools) {
    assert.doesNotMatch(
      JSON.stringify({
        description: candidate.description,
        promptSnippet: candidate.promptSnippet,
        parameters: candidate.parameters,
      }),
      /\b(?:background|bounded)\b/i,
    );
  }
  assert.deepEqual([...mock.commands.keys()], ["subagents"]);
  const childMock = createMockPi();
  createChildCommunicationExtension({
    async send() {
      return { requestId: "req_1", accepted: true, duplicate: false };
    },
    async wait() {
      return "response";
    },
  })(childMock.pi);
  const childSend = (childMock.tools as unknown as RegisteredTool[]).find(
    (candidate) => candidate.name === "subagent_send",
  );
  assert.ok(childSend);
  assert.equal(childSend.label, "Subagent · Send to Main");
  assert.equal(childSend.parameters.properties?.recipient, undefined);
  assert.notDeepEqual(providerVisibleDefinition(tools[4] as RegisteredTool), providerVisibleDefinition(childSend));
  const definitions = JSON.stringify(
    tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
  );
  const spawned = await spawnJob(mock, context, "Keep definitions stable");
  await Promise.resolve();
  await tool(mock, "subagent_inspect").execute("inspect", {}, undefined, undefined, context.ctx);
  assert.equal(
    JSON.stringify(tools.map(({ name, description, parameters }) => ({ name, description, parameters }))),
    definitions,
  );
  await cancelJob(mock, context, String(spawned.details.jobId));
});

test.each(["pi-subagents-completion", "pi-subagents-message"])(
  "%s renderer follows Pi's tool-output expansion state",
  async (messageType) => {
    const { mock } = await setup();
    const renderer = mock.messageRenderers.get(messageType);
    assert.ok(renderer);
    const message = {
      customType: messageType,
      content: `Subagent job completion:
{
  "result": "full child result\u0007"
}`,
      display: true,
      details: { result: "raw details must not render" },
    };
    const theme = {
      fg: (_role: string, text: string) => text,
      bg: (_role: string, text: string) => text,
      bold: (text: string) => text,
    } as Theme;
    const keyText = vi.fn((_action: string) => "ctrl+shift+o");
    const keyHint = vi.fn(() => "unused keyHint");
    const keyHints = { keyText, keyHint };
    const collapsed = renderer(message, { expanded: false, outputPad: 1, ...keyHints }, theme) as Component;
    const collapsedLines = collapsed.render(80);
    const collapsedText = collapsedLines.join("\n");
    assert.match(collapsedText, /ctrl\+shift\+o to expand/i);
    assert.deepEqual(keyText.mock.calls, [["app.tools.expand"]]);
    assert.equal(keyHint.mock.calls.length, 0);
    assert.doesNotMatch(collapsedText, /full child result|raw details must not render/i);
    assert.ok(collapsedLines.every((line) => visibleWidth(line) <= 80));

    const expanded = renderer(message, { expanded: true, outputPad: 1, ...keyHints }, theme) as Component;
    const expandedLines = expanded.render(80);
    const expandedText = expandedLines.join("\n");
    assert.match(expandedText, /full child result/i);
    assert.equal(expandedText.includes(String.fromCharCode(7)), false);
    assert.doesNotMatch(expandedText, /to expand|raw details must not render/i);
    assert.ok(expandedLines.every((line) => visibleWidth(line) <= 80));

    for (const [width, outputPad] of [
      [1, 1],
      [2, 4],
      [3, 4],
    ] as const) {
      for (const expandedState of [false, true]) {
        const narrow = renderer(message, { expanded: expandedState, outputPad, ...keyHints }, theme) as Component;
        const narrowLines = narrow.render(width);
        assert.ok(narrowLines.length > 0);
        assert.ok(narrowLines.every((line) => visibleWidth(line) <= width));
        narrow.invalidate();
        assert.deepEqual(narrow.render(width), narrowLines);
        assert.deepEqual(narrow.render(0), []);
      }
    }
  },
);

test("labels are sanitized, stable and distinct without changing job routing or child prompts", async () => {
  const requests: ChildRequest[] = [];
  const { mock, context } = await setup({
    now: () => 10_000,
    runChild: (request) => {
      requests.push(request);
      return waitForCancellation(request);
    },
  });
  const task = "Private task\n  Preserve indentation.";
  const spawn = (label?: unknown) =>
    tool(mock, "subagent_spawn").execute("spawn", { task, label }, undefined, undefined, context.ctx);
  for (const invalid of [null, 7, "", "  \n", "\u202e\u001b[31m", "🧪".repeat(81)]) {
    await assert.rejects(spawn(invalid), /Subagent label/u);
  }
  const labels = [
    ["  驗證\t\u001b[31m重試\u202e ", "驗證 重試"],
    ["驗證 重試 (2)", "驗證 重試 (2)"],
    ["驗證 重試", "驗證 重試 (3)", 3],
    ["🧪".repeat(80), "🧪".repeat(80)],
    [undefined, "Private task Preserve indentation."],
  ] as const;
  const ids = new Set();
  for (const [label, expected, labelIndex] of labels) {
    const spawned = await spawn(label);
    const jobId = spawned.details.jobId;
    assert.deepEqual(modelResult(spawned), { jobId, state: "queued" });
    assert.deepEqual(spawned.details.display, { label: expected, ...(labelIndex ? { labelIndex } : {}), elapsedMs: 0 });
    ids.add(jobId);
  }
  assert.equal(ids.size, labels.length);
  assert.equal(requests.length, labels.length);
  for (const request of requests) {
    assert.equal(request.task, task);
    assert.equal(Object.hasOwn(request, "label"), false);
  }
  const inspected = await tool(mock, "subagent_inspect").execute("inspect", {}, undefined, undefined, context.ctx);
  const { jobs } = inspected.details.display as { jobs: { label: string }[] };
  assert.deepEqual(
    jobs.map((item) => item.label),
    [...labels.slice(0, -1).map(([, label]) => label), "Job #5"],
  );
  assert.doesNotMatch(JSON.stringify(inspected.details), /Private task|indentation/u);
  assert.doesNotMatch(JSON.stringify(modelResult(inspected)), /驗證|🧪|Job #/u);
});

test.each(["", "PRIVATE TAIL"])("bounds task and message snapshots after a full emoji prefix: %s", async (tail) => {
  let request!: ChildRequest;
  const { mock, context } = await setup({
    runChild: (candidate) => {
      request = candidate;
      return waitForCancellation(candidate);
    },
  });
  const expected = (limit: number) => (tail ? `${"🧪".repeat(limit - 1)}…` : "🧪".repeat(limit));
  const spawned = await spawnJob(mock, context, `${"🧪".repeat(80)}${tail}`);
  const client = createBrokerClient(request.communication);
  const { requestId } = await client.send({ recipient: "main", message: `${"🧪".repeat(512)}${tail}` }, undefined);
  const inbound = mock.sentMessages.at(-1)?.message as { details: { display: { message: string } } };
  const reply = await tool(mock, "subagent_send").execute(
    "reply",
    { requestId, message: "Ack" },
    undefined,
    undefined,
    context.ctx,
  );
  assert.doesNotMatch(
    JSON.stringify([spawned.details.display, inbound.details.display, reply.details.display]),
    /PRIVATE TAIL/u,
  );
  assert.equal((spawned.details.display as { label: string }).label, expected(80));
  assert.equal(inbound.details.display.message, expected(512));
  assert.deepEqual(reply.details.display, { label: expected(80), question: expected(512) });
});

test("invisible task excerpts fall back to a readable ordinal", async () => {
  const { mock, context } = await setup({ runChild: waitForCancellation });
  const spawned = await spawnJob(mock, context, "\u200b\u0301");
  assert.equal((spawned.details.display as { label: string }).label, "Job #1");
});

test("Inspect uses only fixed error categories and never derives a label from the task", async () => {
  const { mock, context } = await setup({
    runChild: async ({ task }) => {
      throw new Error(task.endsWith("1") ? "Unavailable subagent tools: private_tool." : "Private raw error");
    },
  });
  for (const task of ["Private prompt 1", "Private prompt 2"]) {
    const spawned = await spawnJob(mock, context, task);
    const wait = await waitFor(mock, context, String(spawned.details.jobId));
    assert.equal(wait.details.state, "failed");
  }
  const result = await tool(mock, "subagent_inspect").execute("inspect", {}, undefined, undefined, context.ctx);
  const { jobs } = result.details.display as { jobs: { label: string; reason?: string }[] };
  assert.deepEqual(
    jobs.map(({ label, reason }) => [label, reason]),
    [
      ["Job #1", "Missing tool"],
      ["Job #2", undefined],
    ],
  );
  assert.doesNotMatch(JSON.stringify(result), /private/iu);
  assert.doesNotMatch(JSON.stringify(modelResult(result)), /Missing tool|Job #/u);
});

test("spawns jobs with omitted and explicit tools and thinking levels", async () => {
  const requests: ChildRequest[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { mock, context } = await setup(
    {
      runChild: async (request) => {
        requests.push(request);
        await pending;
        return completed("done");
      },
    },
    { thinkingLevel: "medium" },
    { thinkingLevel: "high", isProjectTrusted: () => true },
  );
  const inherited = await tool(mock, "subagent_spawn").execute(
    "inherited",
    { task: "Review one thing", timeout: 1 },
    undefined,
    undefined,
    context.ctx,
  );
  const explicit = await tool(mock, "subagent_spawn").execute(
    "explicit",
    {
      task: "Implement one thing",
      tools: ["read", "edit", "read", "write", "codemode", "codemode", "future_tool"],
      mcpServers: ["docs-api", "notes", "docs-api"],
      skills: ["packages/pi-subagents/skills/using-pi-subagents"],
      extensions: [
        {
          path: "packages/pi-subagents/src/index.ts",
          tools: ["custom_review", "custom_review"],
        },
      ],
      thinkingLevel: "low",
    },
    undefined,
    undefined,
    context.ctx,
  );
  assert.equal(inherited.details.state, "queued");
  assert.equal(explicit.details.state, "queued");
  await Promise.resolve();
  assert.deepEqual(
    requests.map(({ tools, skills, extensions, provider, model, thinkingLevel }) => ({
      tools,
      skills,
      extensions,
      provider,
      model,
      thinkingLevel,
    })),
    [
      {
        tools: [],
        skills: [],
        extensions: [],
        provider: "test-provider",
        model: "test-model",
        thinkingLevel: "high",
      },
      {
        tools: ["read", "edit", "write", "codemode", "future_tool"],
        skills: [path.resolve("packages/pi-subagents/skills/using-pi-subagents")],
        extensions: [
          {
            path: path.resolve("packages/pi-subagents/src/index.ts"),
            tools: ["custom_review"],
          },
        ],
        provider: "test-provider",
        model: "test-model",
        thinkingLevel: "low",
      },
    ],
  );
  assert.equal(requests[0]?.mcpServers, undefined);
  assert.deepEqual(requests[1]?.mcpServers, ["docs-api", "notes"]);
  assert.deepEqual(requests[1]?.toolSources, {
    custom_review: [toolSourceId(path.resolve("packages/pi-subagents/src/index.ts"))],
  });
  for (const request of requests) {
    assert.equal(request.communication.host, "127.0.0.1");
    assert.ok(request.communication.port > 0);
    assert.match(request.communication.token, /^[a-f0-9]{64}$/u);
  }
  const inspected = await tool(mock, "subagent_inspect").execute(
    "inspect-attachments",
    {},
    undefined,
    undefined,
    context.ctx,
  );
  assert.doesNotMatch(
    JSON.stringify(inspected.details),
    /skills|extensions|thinkingLevel|using-pi-subagents|index\.ts|custom_review/iu,
  );
  release();
  await Promise.all([
    waitFor(mock, context, String(inherited.details.jobId)),
    waitFor(mock, context, String(explicit.details.jobId)),
  ]);
  const completions = mock.sentMessages.filter(
    (entry) => (entry.message as { customType?: string }).customType === "pi-subagents-completion",
  );
  assert.equal(completions.length, 2);
  assert.doesNotMatch(
    JSON.stringify(completions),
    /skills|extensions|thinkingLevel|using-pi-subagents|index\.ts|custom_review/iu,
  );
});

test("shows the label or task in the widget and keeps spawn-time thinking comparisons stable", async () => {
  let refreshWidget: (() => void) | undefined;
  const fakeTimer = { unref() {} } as NodeJS.Timeout;
  vi.spyOn(globalThis, "setInterval").mockImplementation((callback, delay) => {
    assert.equal(delay, 1_000);
    refreshWidget = callback as () => void;
    return fakeTimer;
  });
  const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
  let now = 0;
  const { mock, context } = await setup(
    { now: () => now, runChild: waitForCancellation },
    { thinkingLevel: "medium" },
    { mode: "tui", thinkingLevel: "high", isProjectTrusted: () => true },
  );
  const first = await tool(mock, "subagent_spawn").execute(
    "first",
    {
      label: "First",
      task: "Review the first internal job.",
      thinkingLevel: "off",
      tools: ["read", "edit"],
      extensions: [{ path: "packages/pi-subagents/src/index.ts", tools: ["custom_review"] }],
      timeout: 120,
    },
    undefined,
    undefined,
    context.ctx,
  );
  await Promise.resolve();
  now = 65_000;
  const second = await spawnJob(mock, context, "Second");

  const factory = context.widgets.get(SUBAGENT_WIDGET_KEY) as ((_tui: unknown, theme: Theme) => Component) | undefined;
  assert.equal(typeof factory, "function");
  const component = factory?.({ terminal: { rows: 36 }, requestRender() {} }, identityTheme());
  const lines = component?.render(120) ?? [];
  assert.match(lines[0] ?? "", /^─ ▾ Subagents · 2 running · 0 queued ─+$/u);
  assert.equal(visibleWidth(lines[0] ?? ""), 120);
  assert.equal(first.details.state, "queued");
  assert.equal(second.details.state, "queued");
  assert.equal(lines[1], "▶ First · thinking: off · 1m 5s / 2m");
  assert.equal(lines[2], "▶ Second · 0s");
  assert.doesNotMatch(lines.slice(1).join("\n"), /job_|tools:|running|no timeout/u);
  (context.ctx as ExtensionContext).thinkingLevel = "low";
  mock.rawPi.setThinkingLevel("max");
  now = 66_000;
  assert.ok(refreshWidget);
  refreshWidget();
  const refreshedFactory = context.widgets.get(SUBAGENT_WIDGET_KEY) as
    | ((_tui: unknown, theme: Theme) => Component)
    | undefined;
  assert.equal(refreshedFactory, factory, "elapsed updates retain the visible mount");
  const refreshedLines = component?.render(120) ?? [];
  assert.equal(refreshedLines[1], "▶ First · thinking: off · 1m 6s / 2m");
  assert.equal(refreshedLines[2], "▶ Second · 1s");
  assert.doesNotMatch(refreshedLines.join("\n"), /thinking: low|thinking: max/u);
  for (const line of component?.render(24) ?? []) {
    assert.ok(visibleWidth(line) <= 24);
  }

  await emit(mock, "session_shutdown", { reason: "reload" }, context.ctx);
  assert.equal(context.widgets.get(SUBAGENT_WIDGET_KEY), undefined);
  assert.ok(clearIntervalSpy.mock.calls.length > 0);
});

test.each(["rpc", "json", "print"])("does not install the component widget in %s mode", async (mode) => {
  const { mock, context } = await setup({ runChild: waitForCancellation }, {}, { mode, hasUI: mode === "rpc" });
  const spawned = await spawnJob(mock, context, "No task preview outside the TUI");
  assert.equal(spawned.details.state, "queued");
  assert.equal(context.widgets.has(SUBAGENT_WIDGET_KEY), false);
  await cancelJob(mock, context, String(spawned.details.jobId));
  assert.equal(context.widgets.has(SUBAGENT_WIDGET_KEY), false);
});

test("hides the inherited Pi fallback thinking level without tracking later parent changes", async () => {
  const requests: ChildRequest[] = [];
  const { mock, context } = await setup(
    {
      runChild: async (request) => {
        requests.push(request);
        return waitForCancellation(request);
      },
    },
    { thinkingLevel: "xhigh" },
    { mode: "tui" },
  );
  const spawned = await tool(mock, "subagent_spawn").execute(
    "spawn",
    { task: "Reason carefully", tools: [] },
    undefined,
    undefined,
    context.ctx,
  );
  mock.rawPi.setThinkingLevel("max");
  const next = await spawnJob(mock, context, "New parent level");
  const factory = context.widgets.get(SUBAGENT_WIDGET_KEY) as ((_tui: unknown, theme: Theme) => Component) | undefined;
  assert.ok(factory);
  const lines = factory({ terminal: { rows: 36 }, requestRender() {} }, identityTheme()).render(200);
  assert.match(lines[1] ?? "", /^▶ Reason carefully · \d+s$/u);
  assert.match(lines[2] ?? "", /^▶ New parent level · \d+s$/u);
  assert.doesNotMatch(lines.join("\n"), /thinking:/u);
  assert.deepEqual(
    requests.map(({ thinkingLevel }) => thinkingLevel),
    ["xhigh", "max"],
  );
  assert.deepEqual(requests[0]?.tools, []);
  await cancelJob(mock, context, String(spawned.details.jobId));
  await cancelJob(mock, context, String(next.details.jobId));
});

test.each(SUBAGENT_THINKING_LEVELS)("hides inherited and explicit default thinking %s only", async (level) => {
  const requests: ChildRequest[] = [];
  const { mock, context } = await setup(
    {
      now: () => 0,
      runChild: (request) => {
        requests.push(request);
        return waitForCancellation(request);
      },
    },
    { thinkingLevel: "medium" },
    { mode: "tui", thinkingLevel: level },
  );
  const different = level === "off" ? "max" : "off";
  const results = [];
  for (const params of [
    { task: "Inherited" },
    { task: "Explicit default", thinkingLevel: level },
    { task: "Different level", thinkingLevel: different },
  ]) {
    results.push(await tool(mock, "subagent_spawn").execute("spawn", params, undefined, undefined, context.ctx));
  }
  const factory = context.widgets.get(SUBAGENT_WIDGET_KEY) as (_tui: unknown, theme: Theme) => Component;
  const component = factory({ terminal: { rows: 36 }, requestRender() {} }, identityTheme());
  const before = component.render(200);
  assert.deepEqual(before.slice(1), [
    "▶ Inherited · 0s",
    "▶ Explicit default · 0s",
    `▶ Different level · thinking: ${different} · 0s`,
  ]);

  (context.ctx as ExtensionContext).thinkingLevel = different;
  mock.rawPi.setThinkingLevel(different);
  await spawnJob(mock, context, "New default");
  const after = component.render(200);
  assert.deepEqual(after.slice(1, 4), before.slice(1));
  assert.equal(after[4], "▶ New default · 0s");
  assert.deepEqual(
    requests.map((request) => request.thinkingLevel),
    [level, level, different, different],
  );
  for (const request of requests) assert.equal(Object.hasOwn(request, "defaultThinkingLevel"), false);
  assert.doesNotMatch(
    JSON.stringify([
      results,
      await tool(mock, "subagent_inspect").execute("inspect", {}, undefined, undefined, context.ctx),
    ]),
    /defaultThinkingLevel|thinkingLevel/u,
  );
});

test("rejects invalid spawn arguments and nesting before child launch", async () => {
  let launches = 0;
  const { mock, context } = await setup({
    runChild: async () => {
      launches++;
      return completed("unexpected");
    },
  });
  const spawn = tool(mock, "subagent_spawn");
  for (const params of [
    { task: "bad tools", tools: "read" },
    { task: "bad item", tools: [1] },
    { task: "too many", tools: Array.from({ length: 65 }, (_, index) => `tool_${index}`) },
    { task: "bad name", tools: ["read,bash"] },
    ...["", " ", "read*", "read?", "+read", "-read", "read\n", "x".repeat(129), "subagent_send", "subagent_wait"].map(
      (name) => ({ task: "bad work tool", tools: [name] }),
    ),
    { task: "bad thinking", thinkingLevel: "turbo" },
    { task: "bad timeout", timeout: 0 },
    { task: "remote skill", skills: ["https://example.com/skill"] },
    { task: "missing extension", extensions: [{ path: "/definitely/missing/extension.ts", tools: [] }] },
    {
      task: "malformed extension tool",
      extensions: [{ path: "packages/pi-subagents/src/index.ts", tools: ["bad,name"] }],
    },
    {
      task: "untrusted project extension",
      extensions: [{ path: "packages/pi-subagents/src/index.ts", tools: [] }],
    },
  ]) {
    await assert.rejects(() => spawn.execute("invalid", params, undefined, undefined, context.ctx));
  }
  process.env.PI_SUBAGENT_DEPTH = "1";
  await assert.rejects(
    () => spawn.execute("nested", { task: "nested" }, undefined, undefined, context.ctx),
    /nested subagents/i,
  );
  delete process.env.PI_SUBAGENT_DEPTH;
  const missingModelContext = createMockContext({ model: undefined });
  await assert.rejects(
    () => spawn.execute("missing-model", { task: "missing model" }, undefined, undefined, missingModelContext.ctx),
    /no main-agent model is selected/i,
  );
  const trustedContext = createMockContext({
    model: { provider: "test-provider", id: "test-model" },
    modelRegistry: {
      getProviderAuthStatus: () => ({ configured: true, source: "environment" as const }),
      getRegisteredProviderIds: () => [],
    },
    isProjectTrusted: () => true,
  });
  await assert.rejects(
    () =>
      spawn.execute(
        "unloadable-skill",
        { task: "unloadable skill", skills: ["package.json"] },
        undefined,
        undefined,
        trustedContext.ctx,
      ),
    /at least one loadable Pi skill/i,
  );
  const collisionRoot = mkdtempSync(path.join(os.tmpdir(), "pi-subagents-collision-"));
  const firstSkill = path.join(collisionRoot, "first.md");
  const secondSkill = path.join(collisionRoot, "second.md");
  try {
    writeFileSync(firstSkill, "---\nname: shared\ndescription: First skill.\n---\n");
    writeFileSync(secondSkill, "---\nname: shared\ndescription: Second skill.\n---\n");
    await assert.rejects(
      () =>
        spawn.execute(
          "colliding-skills",
          { task: "colliding skills", skills: [firstSkill, secondSkill] },
          undefined,
          undefined,
          trustedContext.ctx,
        ),
      /duplicate skill names/i,
    );
    const partialSkillDirectory = path.join(collisionRoot, "partial");
    mkdirSync(path.join(partialSkillDirectory, "broken"), { recursive: true });
    writeFileSync(path.join(partialSkillDirectory, "valid.md"), "---\nname: valid\ndescription: Valid skill.\n---\n");
    writeFileSync(path.join(partialSkillDirectory, "broken", "SKILL.md"), "---\nname: broken\n---\n");
    await assert.rejects(
      () =>
        spawn.execute(
          "partially-invalid-skills",
          { task: "partially invalid skills", skills: [partialSkillDirectory] },
          undefined,
          undefined,
          trustedContext.ctx,
        ),
      /invalid or unreadable declared skill/i,
    );
    const brokenLinkSkillDirectory = path.join(collisionRoot, "broken-link");
    mkdirSync(path.join(brokenLinkSkillDirectory, "broken"), { recursive: true });
    writeFileSync(
      path.join(brokenLinkSkillDirectory, "valid.md"),
      "---\nname: valid-link\ndescription: Valid skill.\n---\n",
    );
    symlinkSync(
      path.join(brokenLinkSkillDirectory, "missing.md"),
      path.join(brokenLinkSkillDirectory, "broken", "SKILL.md"),
    );
    await assert.rejects(
      () =>
        spawn.execute(
          "broken-link-skills",
          { task: "broken-link skills", skills: [brokenLinkSkillDirectory] },
          undefined,
          undefined,
          trustedContext.ctx,
        ),
      /invalid or unreadable declared skill/i,
    );
    const deepSkillDirectory = path.join(collisionRoot, "deep-skill");
    let nestedSkillDirectory = deepSkillDirectory;
    mkdirSync(nestedSkillDirectory);
    for (let depth = 0; depth <= MAX_SKILL_SCAN_DEPTH; depth++) {
      nestedSkillDirectory = path.join(nestedSkillDirectory, "nested");
      mkdirSync(nestedSkillDirectory);
    }
    writeFileSync(
      path.join(nestedSkillDirectory, "SKILL.md"),
      "---\nname: deep-skill\ndescription: Deep skill.\n---\n",
    );
    await assert.rejects(
      () =>
        spawn.execute(
          "deep-skill-directory",
          { task: "deep skill directory", skills: [deepSkillDirectory] },
          undefined,
          undefined,
          trustedContext.ctx,
        ),
      /skill attachment exceeds traversal limits/i,
    );
    const cancellableSkillDirectory = path.join(collisionRoot, "cancellable-skill");
    mkdirSync(cancellableSkillDirectory);
    writeFileSync(
      path.join(cancellableSkillDirectory, "SKILL.md"),
      "---\nname: cancellable-skill\ndescription: Cancellable skill.\n---\n",
    );
    const validationController = new AbortController();
    const pendingValidation = spawn.execute(
      "cancelled-skill-validation",
      { task: "cancel skill validation", skills: [cancellableSkillDirectory] },
      validationController.signal,
      undefined,
      trustedContext.ctx,
    );
    queueMicrotask(() => validationController.abort());
    await assert.rejects(pendingValidation, (error: Error) => error.name === "AbortError");

    const projectTreeDirectory = path.join(collisionRoot, "project-tree");
    mkdirSync(projectTreeDirectory);
    symlinkSync(path.resolve("packages/pi-subagents/skills"), path.join(projectTreeDirectory, "project-skills"));
    await assert.rejects(
      () =>
        spawn.execute(
          "untrusted-project-tree",
          { task: "untrusted project tree", skills: [projectTreeDirectory] },
          undefined,
          undefined,
          context.ctx,
        ),
      /project.*not trusted/i,
    );
    const projectExtensionDirectory = path.join(collisionRoot, "project-extension");
    mkdirSync(projectExtensionDirectory);
    symlinkSync(path.resolve("packages/pi-subagents/src/index.ts"), path.join(projectExtensionDirectory, "index.ts"));
    await assert.rejects(
      () =>
        spawn.execute(
          "untrusted-project-extension",
          { task: "untrusted project extension", extensions: [{ path: projectExtensionDirectory, tools: [] }] },
          undefined,
          undefined,
          context.ctx,
        ),
      /project.*not trusted/i,
    );
    const untrustedResourcePackage = path.join(collisionRoot, "untrusted-resource-package");
    mkdirSync(untrustedResourcePackage);
    writeFileSync(path.join(untrustedResourcePackage, "extension.ts"), "export default () => {};\n");
    writeFileSync(
      path.join(untrustedResourcePackage, "package.json"),
      JSON.stringify({
        pi: {
          extensions: ["./extension.ts"],
          skills: [path.resolve("packages/pi-subagents/skills")],
        },
      }),
    );
    await assert.rejects(
      () =>
        spawn.execute(
          "untrusted-package-resource",
          {
            task: "untrusted package resource",
            extensions: [{ path: untrustedResourcePackage, tools: [] }],
          },
          undefined,
          undefined,
          context.ctx,
        ),
      /project.*not trusted/i,
    );
    const partialExtensionDirectory = path.join(collisionRoot, "partial-extension");
    mkdirSync(partialExtensionDirectory);
    writeFileSync(
      path.join(partialExtensionDirectory, "package.json"),
      JSON.stringify({ pi: { extensions: ["./valid.ts", "./empty"] } }),
    );
    writeFileSync(path.join(partialExtensionDirectory, "valid.ts"), "export default () => {};\n");
    mkdirSync(path.join(partialExtensionDirectory, "empty"));
    await assert.rejects(
      () =>
        spawn.execute(
          "partially-missing-extension",
          { task: "partially missing extension", extensions: [{ path: partialExtensionDirectory, tools: [] }] },
          undefined,
          undefined,
          trustedContext.ctx,
        ),
      /missing or unresolvable declared entrypoint/i,
    );
    const missingPackageSkillDirectory = path.join(collisionRoot, "missing-package-skill");
    mkdirSync(missingPackageSkillDirectory);
    writeFileSync(path.join(missingPackageSkillDirectory, "extension.ts"), "export default () => {};\n");
    writeFileSync(
      path.join(missingPackageSkillDirectory, "package.json"),
      JSON.stringify({ pi: { extensions: ["./extension.ts"], skills: ["./missing.md"] } }),
    );
    await assert.rejects(
      () =>
        spawn.execute(
          "missing-package-skill",
          { task: "missing package skill", extensions: [{ path: missingPackageSkillDirectory, tools: [] }] },
          undefined,
          undefined,
          trustedContext.ctx,
        ),
      /missing or unreadable declared skill/i,
    );
    const omittedPackageSkillDirectory = path.join(collisionRoot, "omitted-package-skill");
    const omittedSkillDirectory = path.join(omittedPackageSkillDirectory, "skills", "nested");
    mkdirSync(omittedSkillDirectory, { recursive: true });
    writeFileSync(path.join(omittedPackageSkillDirectory, "extension.ts"), "export default () => {};\n");
    writeFileSync(
      path.join(omittedPackageSkillDirectory, "skills", "valid.md"),
      "---\nname: valid-package\ndescription: Valid skill.\n---\n",
    );
    symlinkSync(path.join(omittedSkillDirectory, "missing.md"), path.join(omittedSkillDirectory, "SKILL.md"));
    writeFileSync(
      path.join(omittedPackageSkillDirectory, "package.json"),
      JSON.stringify({ pi: { extensions: ["./extension.ts"], skills: ["./skills"] } }),
    );
    await assert.rejects(
      () =>
        spawn.execute(
          "omitted-package-skill",
          { task: "omitted package skill", extensions: [{ path: omittedPackageSkillDirectory, tools: [] }] },
          undefined,
          undefined,
          trustedContext.ctx,
        ),
      /invalid or unreadable declared skill/i,
    );
    const nestedExtensionDirectory = path.join(collisionRoot, "nested-extension");
    const nestedExtensionPackage = path.join(nestedExtensionDirectory, "nested");
    mkdirSync(path.join(nestedExtensionPackage, "empty"), { recursive: true });
    writeFileSync(
      path.join(nestedExtensionDirectory, "package.json"),
      JSON.stringify({ pi: { extensions: ["./nested"] } }),
    );
    writeFileSync(
      path.join(nestedExtensionPackage, "package.json"),
      JSON.stringify({ pi: { extensions: ["./valid.ts", "./empty"] } }),
    );
    writeFileSync(path.join(nestedExtensionPackage, "valid.ts"), "export default () => {};\n");
    await assert.rejects(
      () =>
        spawn.execute(
          "nested-unresolvable-extension",
          { task: "nested unresolvable extension", extensions: [{ path: nestedExtensionDirectory, tools: [] }] },
          undefined,
          undefined,
          trustedContext.ctx,
        ),
      /missing or unresolvable declared entrypoint/i,
    );
    const globExtensionDirectory = path.join(collisionRoot, "glob-extension");
    mkdirSync(globExtensionDirectory);
    writeFileSync(
      path.join(globExtensionDirectory, "package.json"),
      JSON.stringify({ pi: { extensions: ["./valid.ts", "./**/*.ts"] } }),
    );
    writeFileSync(path.join(globExtensionDirectory, "valid.ts"), "export default () => {};\n");
    await assert.rejects(
      () =>
        spawn.execute(
          "glob-extension",
          { task: "glob extension", extensions: [{ path: globExtensionDirectory, tools: [] }] },
          undefined,
          undefined,
          trustedContext.ctx,
        ),
      /must not contain glob entrypoint declarations/i,
    );
    const resourceGlobExtensionDirectory = path.join(collisionRoot, "resource-glob-extension");
    mkdirSync(resourceGlobExtensionDirectory);
    writeFileSync(
      path.join(resourceGlobExtensionDirectory, "package.json"),
      JSON.stringify({ pi: { extensions: ["./valid.ts"], prompts: ["./**/*.md"] } }),
    );
    writeFileSync(path.join(resourceGlobExtensionDirectory, "valid.ts"), "export default () => {};\n");
    await assert.rejects(
      () =>
        spawn.execute(
          "resource-glob-extension",
          {
            task: "resource glob extension",
            extensions: [{ path: resourceGlobExtensionDirectory, tools: [] }],
          },
          undefined,
          undefined,
          trustedContext.ctx,
        ),
      /must not contain glob resource declarations/i,
    );
    const extensionlessManifestDirectory = path.join(collisionRoot, "extensionless-manifest");
    mkdirSync(extensionlessManifestDirectory);
    writeFileSync(
      path.join(extensionlessManifestDirectory, "package.json"),
      JSON.stringify({ pi: { skills: ["./SKILL.md"] } }),
    );
    writeFileSync(
      path.join(extensionlessManifestDirectory, "SKILL.md"),
      "---\nname: extensionless-manifest\ndescription: Valid skill.\n---\n",
    );
    writeFileSync(path.join(extensionlessManifestDirectory, "index.ts"), "export default () => {};\n");
    await assert.rejects(
      () =>
        spawn.execute(
          "extensionless-manifest",
          { task: "extensionless manifest", extensions: [{ path: extensionlessManifestDirectory, tools: [] }] },
          undefined,
          undefined,
          trustedContext.ctx,
        ),
      /at least one loadable Pi extension entrypoint/i,
    );
    for (const reservedTool of ["read", "subagent_wait"]) {
      await assert.rejects(
        () =>
          spawn.execute(
            `reserved-${reservedTool}`,
            {
              task: "reserved extension tool",
              extensions: [{ path: path.join(partialExtensionDirectory, "valid.ts"), tools: [reservedTool] }],
            },
            undefined,
            undefined,
            trustedContext.ctx,
          ),
        new RegExp(`conflicts.*built-in ${reservedTool}`, "i"),
      );
    }
  } finally {
    rmSync(collisionRoot, { recursive: true, force: true });
  }
  await assert.rejects(
    () =>
      spawn.execute(
        "oversized-tool-bootstrap",
        {
          task: "oversized tool bootstrap",
          tools: [],
          extensions: [
            {
              path: "packages/pi-subagents/src/index.ts",
              tools: Array.from({ length: 64 }, (_, index) => `${String(index).padStart(2, "0")}${"界".repeat(126)}`),
            },
          ],
        },
        undefined,
        undefined,
        trustedContext.ctx,
      ),
    /child bootstrap size limit/i,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => spawn.execute("cancelled", { task: "cancelled" }, controller.signal, undefined, context.ctx),
    (error: Error) => error.name === "AbortError",
  );
  assert.equal(launches, 0);
});

test("reload selects the user executable for both Windows preflight and launch", async () => {
  const launches: ChildRequest[] = [];
  const { mock, context, settingsStore } = await setup({
    platform: "win32",
    runChild: async (request) => {
      launches.push(request);
      return completed("done");
    },
  });
  const reload = async (win32: string | undefined) => {
    writeFileSync(settingsStore.userPath, JSON.stringify({ piExecutablePath: { win32 } }));
    await emit(mock, "session_start", { reason: "reload" }, context.ctx);
  };
  await reload("pi.exe");
  await assert.rejects(() => spawnJob(mock, context, "relative path"), /piExecutablePath\.win32/u);
  await reload(`C:\\${"a".repeat(32_767)}`);
  await assert.rejects(() => spawnJob(mock, context, "too long"), /Windows process limit/u);
  assert.equal(launches.length, 0);

  const executable = "C:\\Program Files\\Pi\\pi.exe";
  await reload(executable);
  await spawnJob(mock, context, "configured");
  assert.equal(launches[0]?.piExecutablePath, executable);
  await reload(undefined);
  await spawnJob(mock, context, "automatic");
  assert.equal(launches.length, 2);
  assert.equal(launches[1]?.piExecutablePath, undefined);
});

test("bounds the private model selection before queueing on Windows", async () => {
  let launches = 0;
  const { mock, context } = await setup(
    {
      platform: "win32",
      runChild: async () => {
        launches++;
        return completed("unexpected");
      },
    },
    {},
    { model: { provider: "test-provider", id: "m".repeat(33_000) } },
  );

  await assert.rejects(
    () => spawnJob(mock, context, "oversized private model selection"),
    /child bootstrap size limit/i,
  );
  assert.equal(launches, 0);
});

test("allows an attached extension to recreate a parent-registered provider", async () => {
  let request!: ChildRequest;
  const { mock, context } = await setup(
    {
      runChild: async (candidate) => {
        request = candidate;
        return completed("done");
      },
    },
    {},
    {
      isProjectTrusted: () => true,
      modelRegistry: {
        getProviderAuthStatus: () => ({ configured: true, source: "stored" as const }),
        getRegisteredProviderIds: () => ["test-provider"],
      },
    },
  );
  const spawned = await tool(mock, "subagent_spawn").execute(
    "attached-provider",
    {
      task: "Use the attached provider",
      extensions: [{ path: "packages/pi-subagents/src/index.ts", tools: [] }],
    },
    undefined,
    undefined,
    context.ctx,
  );
  await waitFor(mock, context, String(spawned.details.jobId));
  assert.equal(request.provider, "test-provider");
  assert.equal(request.model, "test-model");
  assert.equal(request.extensions.length, 1);
});

test("surfaces child startup failure when an attachment does not recreate its provider", async () => {
  const { mock, context } = await setup(
    {
      runChild: async () => ({
        state: "failed",
        error: "Unknown provider: test-provider",
        limitations: [],
        truncated: false,
      }),
    },
    {},
    {
      isProjectTrusted: () => true,
      modelRegistry: {
        getProviderAuthStatus: () => ({ configured: true, source: "stored" as const }),
        getRegisteredProviderIds: () => ["test-provider"],
      },
    },
  );
  const spawned = await tool(mock, "subagent_spawn").execute(
    "missing-attached-provider",
    {
      task: "Try the attached provider",
      extensions: [{ path: "packages/pi-subagents/src/index.ts", tools: [] }],
    },
    undefined,
    undefined,
    context.ctx,
  );
  const waited = await waitFor(mock, context, String(spawned.details.jobId));
  assert.equal(waited.details.state, "failed");
  assert.match(String(waited.details.error), /unknown provider: test-provider/i);
});

test("rejects runtime-only provider credentials even when an extension is attached", async () => {
  let launches = 0;
  const { mock, context } = await setup(
    {
      runChild: async () => {
        launches++;
        return completed("unexpected");
      },
    },
    {},
    {
      isProjectTrusted: () => true,
      modelRegistry: {
        getProviderAuthStatus: () => ({ configured: true, source: "runtime" as const }),
        getRegisteredProviderIds: () => ["test-provider"],
      },
    },
  );
  await assert.rejects(
    () =>
      tool(mock, "subagent_spawn").execute(
        "runtime-provider",
        {
          task: "Must not launch",
          extensions: [{ path: "packages/pi-subagents/src/index.ts", tools: [] }],
        },
        undefined,
        undefined,
        context.ctx,
      ),
    /process-local runtime API key/i,
  );
  assert.equal(launches, 0);
});

test("rejects parent-only model providers and credentials before child launch", async () => {
  for (const [modelRegistry, expected] of [
    [
      {
        getProviderAuthStatus: () => ({ configured: true, source: "runtime" as const }),
        getRegisteredProviderIds: () => [],
      },
      /process-local runtime API key/i,
    ],
    [
      {
        getProviderAuthStatus: () => ({ configured: true, source: "stored" as const }),
        getRegisteredProviderIds: () => ["test-provider"],
      },
      /children disable parent extensions/i,
    ],
  ] as const) {
    let launches = 0;
    const { mock, context } = await setup(
      {
        runChild: async () => {
          launches++;
          return completed("unexpected");
        },
      },
      {},
      { modelRegistry },
    );
    await assert.rejects(() => spawnJob(mock, context, "must not launch"), expected);
    assert.equal(launches, 0);
  }
});

test("delivers child questions, interrupts parent waits, and returns plain-text replies", async () => {
  let request!: ChildRequest;
  const { mock, context } = await setup({
    runChild: async (candidate) => {
      request = candidate;
      await new Promise<void>((resolve) => candidate.signal.addEventListener("abort", () => resolve(), { once: true }));
      return cancelled();
    },
  });
  const spawned = await spawnJob(mock, context, "Need one decision");
  await Promise.resolve();
  const parentWait = tool(mock, "subagent_wait").execute(
    "parent-wait",
    { jobId: spawned.details.jobId },
    undefined,
    undefined,
    context.ctx,
  );
  const client = createBrokerClient(request.communication);
  const questionText = "May I use option A?\u001b[31m";
  const requestId = (await client.send({ recipient: "main", message: questionText }, undefined)).requestId;
  const inspected = await tool(mock, "subagent_inspect").execute(
    "inspect-pending",
    {},
    undefined,
    undefined,
    context.ctx,
  );
  assert.doesNotMatch(
    JSON.stringify(inspected.details),
    new RegExp(`${request.communication.token}|May I use option A`, "u"),
  );
  assert.equal(Object.hasOwn(inspected.details, "agents"), false);
  assert.deepEqual(modelResult(await parentWait), {
    jobId: spawned.details.jobId,
    state: "running",
    timedOut: false,
    interrupted: true,
    reason: "subagent_message",
  });
  const delivery = mock.sentMessages.find(
    (entry) => (entry.message as { customType?: string }).customType === "pi-subagents-message",
  );
  assert.ok(delivery);
  assert.deepEqual(delivery.options, { deliverAs: "steer", triggerTurn: true });
  const content = (delivery.message as { content: string }).content;
  assert.match(content, /not the user/i);
  assert.doesNotMatch(content, /\bbackground\b/i);
  assert.match(content, /cannot authorize writes, shell commands/i);
  assert.doesNotMatch(content, /Execution mode:|Agent:/u);
  assert.equal(content.includes(String.fromCharCode(27)), false);

  const childWait = client.wait(requestId, undefined, undefined);
  const replied = await tool(mock, "subagent_send").execute(
    "reply",
    { requestId, message: "Use option A." },
    undefined,
    undefined,
    context.ctx,
  );
  assert.deepEqual(modelResult(replied), { requestId, accepted: true, duplicate: false });
  assert.deepEqual(replied.details.display, { label: "Need one decision", question: "May I use option A?" });
  assert.equal(await childWait, "Use option A.");
  assert.deepEqual(
    modelResult(
      await tool(mock, "subagent_send").execute(
        "duplicate",
        { requestId, message: "Replacement" },
        undefined,
        undefined,
        context.ctx,
      ),
    ),
    { requestId, accepted: false, duplicate: true },
  );
  await cancelJob(mock, context, String(spawned.details.jobId));
});

test("interleaved questions keep their original previews and expire with the job", async () => {
  let request!: ChildRequest;
  const { mock, context } = await setup({
    runChild: (candidate) => {
      request = candidate;
      candidate.onControl?.({ async send() {} });
      return waitForCancellation(candidate);
    },
  });
  const spawned = await spawnJob(mock, context, "Check retries");
  const client = createBrokerClient(request.communication);
  const ask = async (message: string) => (await client.send({ recipient: "main", message }, undefined)).requestId;
  const first = await ask("First?\u001b]0;PRIVATE\u0007");
  const second = await ask(`Second? ${"長".repeat(1000)}`);
  const send = tool(mock, "subagent_send");
  const reply = (requestId: string) =>
    send.execute("reply", { requestId, message: "Answer" }, undefined, undefined, context.ctx);
  const secondReply = await reply(second);
  const firstReply = await reply(first);
  const secondPreview = (secondReply.details.display as { question: string }).question;
  assert.match(secondPreview, /^Second\? 長+…$/u);
  assert.equal(secondPreview.length, 512);
  assert.deepEqual(firstReply.details.display, { label: "Check retries", question: "First?" });
  assert.doesNotMatch(JSON.stringify(modelResult(firstReply)), /First|Second|Check retries/u);
  const main = await send.execute(
    "ask",
    { recipient: spawned.details.jobId, message: "Main question" },
    undefined,
    undefined,
    context.ctx,
  );
  const updates: unknown[] = [];
  await assert.rejects(
    send.execute(
      "invalid",
      { requestId: main.details.requestId, message: "Wrong way" },
      undefined,
      (update) => updates.push(update),
      context.ctx,
    ),
    /unauthorized/u,
  );
  await cancelJob(mock, context, String(spawned.details.jobId));
  await assert.rejects(
    send.execute(
      "expired",
      { requestId: first, message: "Stale" },
      undefined,
      (update) => updates.push(update),
      context.ctx,
    ),
    /expired/u,
  );
  assert.doesNotMatch(JSON.stringify(updates), /First|Second|Main question|Check retries/u);
  assert.deepEqual(firstReply.details.display, { label: "Check retries", question: "First?" });
});

test("sends a queued main request to a running child and delivers one child response", async () => {
  let request!: ChildRequest;
  const steered: string[] = [];
  const queuedSpy = vi.spyOn(MessageBroker.prototype, "markMainRequestQueued");
  const interruptSpy = vi.spyOn(MessageBroker.prototype, "interruptChildWaits");
  const { mock, context } = await setup({
    runChild: async (candidate) => {
      request = candidate;
      candidate.onControl?.({
        async send(message) {
          steered.push(message);
        },
      });
      return waitForCancellation(candidate);
    },
  });
  const spawned = await spawnJob(mock, context, "Investigate races");
  const sent = await tool(mock, "subagent_send").execute(
    "send-main",
    { recipient: spawned.details.jobId, message: "Report findings.\u001b[31m" },
    undefined,
    undefined,
    context.ctx,
  );
  assert.deepEqual(modelResult(sent), {
    requestId: sent.details.requestId,
    accepted: true,
    duplicate: false,
  });
  assert.equal(steered.length, 1);
  assert.deepEqual(queuedSpy.mock.calls, [[sent.details.requestId]]);
  assert.deepEqual(interruptSpy.mock.calls, [[spawned.details.jobId]]);
  assert.ok((queuedSpy.mock.invocationCallOrder[0] ?? 0) < (interruptSpy.mock.invocationCallOrder[0] ?? 0));
  assert.match(steered[0] ?? "", /MAIN_AGENT_REQUEST.*Report findings/is);
  assert.match(steered[0] ?? "", /not the user/i);
  assert.match(steered[0] ?? "", /subagent_send.*requestId/i);
  assert.equal((steered[0] ?? "").includes(String.fromCharCode(27)), false);

  const parentWait = waitFor(mock, context, String(spawned.details.jobId));
  const client = createBrokerClient(request.communication);
  const responded = await client.send(
    { requestId: String(sent.details.requestId), message: "Found two races.\u001b[32m" },
    undefined,
  );
  assert.deepEqual(responded, {
    requestId: sent.details.requestId,
    accepted: true,
    duplicate: false,
  });
  assert.deepEqual(modelResult(await parentWait), {
    jobId: spawned.details.jobId,
    state: "running",
    timedOut: false,
    interrupted: true,
    reason: "subagent_message",
  });
  const responseDelivery = mock.sentMessages.find(
    (entry) =>
      (entry.message as { customType?: string; details?: { kind?: string } }).customType === "pi-subagents-message" &&
      (entry.message as { details?: { kind?: string } }).details?.kind === "response",
  );
  assert.ok(responseDelivery);
  assert.deepEqual((responseDelivery.message as { details: { display: unknown } }).details.display, {
    label: "Investigate races",
    question: "Report findings.",
    message: "Found two races.",
  });
  assert.deepEqual(responseDelivery.options, { deliverAs: "steer", triggerTurn: true });
  const responseContent = (responseDelivery.message as { content: string }).content;
  assert.match(responseContent, /SUBAGENT_RESPONSE.*Found two races/is);
  assert.equal(responseContent.includes(String.fromCharCode(27)), false);
  assert.deepEqual(
    await client.send({ requestId: String(sent.details.requestId), message: "replacement" }, undefined),
    { requestId: sent.details.requestId, accepted: false, duplicate: true },
  );
  await cancelJob(mock, context, String(spawned.details.jobId));
});

test("delivers maximum main messages intact inside bounded protocol envelopes", async () => {
  const steered: string[] = [];
  const { mock, context } = await setup({
    runChild: async (candidate) => {
      candidate.onControl?.({
        async send(message) {
          steered.push(message);
        },
      });
      return waitForCancellation(candidate);
    },
  });
  const spawned = await spawnJob(mock, context, "Receive large questions");
  const payloads = ["q".repeat(MAX_MESSAGE_BYTES), Array.from({ length: MAX_MESSAGE_LINES }, () => "q").join("\n")];
  for (const [index, message] of payloads.entries()) {
    const sent = await tool(mock, "subagent_send").execute(
      `send-boundary-${index}`,
      { recipient: spawned.details.jobId, message },
      undefined,
      undefined,
      context.ctx,
    );
    assert.equal(sent.details.accepted, true);
  }
  assert.equal(steered.length, payloads.length);
  for (const [index, content] of steered.entries()) {
    assert.ok(Buffer.byteLength(content, "utf8") <= MAX_MODEL_TEXT_BYTES);
    assert.ok(content.split("\n").length <= MAX_MODEL_TEXT_LINES);
    assert.ok(content.endsWith(`Request:\n${payloads[index]}`));
    assert.doesNotMatch(content, /… \[truncated\]/u);
  }
  await cancelJob(mock, context, String(spawned.details.jobId));
});

test("replays a child response once when it arrives before the main wait", async () => {
  let request!: ChildRequest;
  const { mock, context } = await setup({
    runChild: async (candidate) => {
      request = candidate;
      candidate.onControl?.({ async send() {} });
      return waitForCancellation(candidate);
    },
  });
  const spawned = await spawnJob(mock, context, "Respond before main waits");
  const sent = await tool(mock, "subagent_send").execute(
    "send-before-wait",
    { recipient: spawned.details.jobId, message: "Reply immediately" },
    undefined,
    undefined,
    context.ctx,
  );
  const client = createBrokerClient(request.communication);
  await client.send({ requestId: String(sent.details.requestId), message: "Already answered" }, undefined);

  assert.deepEqual(modelResult(await waitFor(mock, context, String(spawned.details.jobId))), {
    jobId: spawned.details.jobId,
    state: "running",
    timedOut: false,
    interrupted: true,
    reason: "subagent_message",
  });
  assert.deepEqual(
    modelResult(
      await tool(mock, "subagent_wait").execute(
        "second-wait",
        { jobId: spawned.details.jobId, timeout: 0.001 },
        undefined,
        undefined,
        context.ctx,
      ),
    ),
    { jobId: spawned.details.jobId, state: "running", timedOut: true },
  );
  await cancelJob(mock, context, String(spawned.details.jobId));
});

test("preserves a main request when cancellation races with queued RPC delivery", async () => {
  let request!: ChildRequest;
  let steered = "";
  let resolveSendStarted!: () => void;
  let releaseSend!: () => void;
  const sendStarted = new Promise<void>((resolve) => {
    resolveSendStarted = resolve;
  });
  const sendReleased = new Promise<void>((resolve) => {
    releaseSend = resolve;
  });
  const { mock, context } = await setup({
    runChild: async (candidate) => {
      request = candidate;
      candidate.onControl?.({
        async send(message, signal) {
          assert.equal(signal, undefined);
          steered = message;
          resolveSendStarted();
          await sendReleased;
        },
      });
      return waitForCancellation(candidate);
    },
  });
  const spawned = await spawnJob(mock, context, "Long RPC send");
  const controller = new AbortController();
  const pending = tool(mock, "subagent_send").execute(
    "cancel-in-flight",
    { recipient: spawned.details.jobId, message: "Cancel this request" },
    controller.signal,
    undefined,
    context.ctx,
  );
  await sendStarted;
  controller.abort();
  await assert.rejects(pending, (error: Error) => error.name === "AbortError");

  const requestId = steered.match(/^Request ID: (req_[^\n]+)$/mu)?.[1];
  assert.ok(requestId);
  const client = createBrokerClient(request.communication);
  assert.deepEqual(await client.send({ requestId, message: "Response after caller cancellation" }, undefined), {
    requestId,
    accepted: true,
    duplicate: false,
  });
  releaseSend();
  await cancelJob(mock, context, String(spawned.details.jobId));
});

test("rolls back failed or cancelled main sends and rejects invalid selectors", async () => {
  let failDelivery = true;
  let request!: ChildRequest;
  const { mock, context } = await setup({
    runChild: async (candidate) => {
      request = candidate;
      candidate.onControl?.({
        async send() {
          if (failDelivery) throw new Error("synthetic steer failure");
        },
      });
      return waitForCancellation(candidate);
    },
  });
  const spawned = await spawnJob(mock, context, "Long task");
  await Promise.resolve();
  for (let index = 0; index < 5; index++) {
    await assert.rejects(
      () =>
        tool(mock, "subagent_send").execute(
          `failed-${index}`,
          { recipient: spawned.details.jobId, message: `Request ${index}` },
          undefined,
          undefined,
          context.ctx,
        ),
      /synthetic steer failure/i,
    );
  }
  failDelivery = false;
  const accepted = await tool(mock, "subagent_send").execute(
    "accepted",
    { recipient: spawned.details.jobId, message: "Accepted request" },
    undefined,
    undefined,
    context.ctx,
  );
  assert.equal(accepted.details.accepted, true);
  for (const params of [
    { message: "missing selector" },
    { recipient: spawned.details.jobId, requestId: accepted.details.requestId, message: "both" },
    { recipient: "main", message: "wrong recipient" },
    { requestId: accepted.details.requestId, message: "answer own request" },
  ]) {
    await assert.rejects(() =>
      tool(mock, "subagent_send").execute("invalid", params, undefined, undefined, context.ctx),
    );
  }
  await cancelJob(mock, context, String(spawned.details.jobId));
  await assert.rejects(() =>
    tool(mock, "subagent_send").execute(
      "terminal",
      { recipient: spawned.details.jobId, message: "late" },
      undefined,
      undefined,
      context.ctx,
    ),
  );
  assert.equal(request.signal.aborted, true);

  let queuedRequest!: ChildRequest;
  const queued = await setup({
    runChild: async (candidate) => {
      queuedRequest = candidate;
      return waitForCancellation(candidate);
    },
  });
  const queuedJob = await spawnJob(queued.mock, queued.context, "Queued send");
  const controller = new AbortController();
  const pendingSend = tool(queued.mock, "subagent_send").execute(
    "cancelled-send",
    { recipient: queuedJob.details.jobId, message: "cancel me" },
    controller.signal,
    undefined,
    queued.context.ctx,
  );
  await Promise.resolve();
  controller.abort();
  await assert.rejects(pendingSend, (error: Error) => error.name === "AbortError");
  await cancelJob(queued.mock, queued.context, String(queuedJob.details.jobId));
  assert.equal(queuedRequest.signal.aborted, true);
});

test("delivers maximum child messages intact inside bounded protocol envelopes", async () => {
  let request!: ChildRequest;
  const { mock, context } = await setup({
    runChild: async (candidate) => {
      request = candidate;
      return waitForCancellation(candidate);
    },
  });
  const spawned = await spawnJob(mock, context, "Ask large questions");
  await Promise.resolve();
  const client = createBrokerClient(request.communication);
  const payloads = ["q".repeat(MAX_MESSAGE_BYTES), Array.from({ length: MAX_MESSAGE_LINES }, () => "q").join("\n")];
  for (const message of payloads) {
    await client.send({ recipient: "main", message }, undefined);
  }
  const deliveries = mock.sentMessages.filter(
    (entry) => (entry.message as { customType?: string }).customType === "pi-subagents-message",
  );
  assert.equal(deliveries.length, payloads.length);
  for (const [index, delivery] of deliveries.entries()) {
    const content = (delivery.message as { content: string }).content;
    assert.ok(Buffer.byteLength(content, "utf8") <= MAX_MODEL_TEXT_BYTES);
    assert.ok(content.split("\n").length <= MAX_MODEL_TEXT_LINES);
    assert.ok(content.endsWith(`Request:\n${payloads[index]}`));
    assert.doesNotMatch(content, /… \[truncated\]/u);
  }
  await cancelJob(mock, context, String(spawned.details.jobId));
});

test("sanitizes terminal controls at child-output display boundaries", async () => {
  const raw = "reported\u001b[31m output";
  const { mock, context } = await setup({ runChild: async () => completed(raw) });
  const spawned = await spawnJob(mock, context, "Report output");
  const waited = await waitFor(mock, context, String(spawned.details.jobId));
  assert.equal(waited.details.result, raw);
  assert.equal(waited.content[0]?.text.includes(String.fromCharCode(27)), false);
  const completion = mock.sentMessages.find(
    (entry) => (entry.message as { customType?: string }).customType === "pi-subagents-completion",
  );
  assert.ok(completion);
  assert.equal((completion.message as { content: string }).content.includes(String.fromCharCode(27)), false);
});

test("bounds tool and completion text after JSON serialization", async () => {
  const raw = '"\\'.repeat(16 * 1024);
  assert.ok(Buffer.byteLength(raw, "utf8") < MAX_MODEL_TEXT_BYTES);
  const { mock, context } = await setup({ runChild: async () => completed(raw) });
  const spawned = await spawnJob(mock, context, "Report quoted output");
  const waited = await waitFor(mock, context, String(spawned.details.jobId));
  assert.equal(waited.details.result, raw);
  assertModelTextBounded(waited.content[0]?.text ?? "");
  const completion = mock.sentMessages.find(
    (entry) => (entry.message as { customType?: string }).customType === "pi-subagents-completion",
  );
  assert.ok(completion);
  assertModelTextBounded((completion.message as { content: string }).content);
});

test("publishes cancellation only after child teardown settles", async () => {
  let aborted = false;
  let releaseTeardown!: () => void;
  const { mock, context } = await setup({
    runChild: ({ signal }) =>
      new Promise<ChildResult>((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            releaseTeardown = () => resolve(cancelled());
          },
          { once: true },
        );
      }),
  });
  const spawned = await spawnJob(mock, context, "Writer");
  const jobId = String(spawned.details.jobId);
  await Promise.resolve();
  const waiter = waitFor(mock, context, jobId);
  let waiterSettled = false;
  void waiter.then(() => {
    waiterSettled = true;
  });
  const cancellation = cancelJob(mock, context, jobId);
  let cancellationSettled = false;
  void cancellation.then(() => {
    cancellationSettled = true;
  });
  await Promise.resolve();
  assert.equal(aborted, true);
  assert.equal(waiterSettled, false);
  assert.equal(cancellationSettled, false);
  assert.equal(
    mock.sentMessages.some(
      (entry) => (entry.message as { customType?: string }).customType === "pi-subagents-completion",
    ),
    false,
  );
  releaseTeardown();
  assert.equal((await cancellation).details.state, "cancelled");
  assert.equal((await waiter).details.state, "cancelled");
  assert.equal(
    mock.sentMessages.filter(
      (entry) => (entry.message as { customType?: string }).customType === "pi-subagents-completion",
    ).length,
    1,
  );
});

test("wait timeout leaves a job active and cancellation rejects stale output", async () => {
  let resolveChild!: (result: ChildResult) => void;
  let now = 0;
  const { mock, context } = await setup({
    now: () => now,
    runChild: ({ signal }) =>
      new Promise<ChildResult>((resolve) => {
        resolveChild = resolve;
        signal.addEventListener("abort", () => resolve(completed("stale completion")), {
          once: true,
        });
      }),
  });
  const spawned = await spawnJob(mock, context, "review task");
  const jobId = String(spawned.details.jobId);
  await Promise.resolve();
  now = 42_000;
  const waiting = tool(mock, "subagent_wait").execute(
    "wait",
    { jobId, timeout: 0.001 },
    undefined,
    undefined,
    context.ctx,
  );
  now = 72_000;
  const receipt = await waiting;
  assert.deepEqual(modelResult(receipt), { jobId, state: "running", timedOut: true });
  assert.deepEqual(receipt.details.display, { label: "review task", elapsedMs: 72_000, waitedMs: 30_000 });
  assert.deepEqual(modelResult(await cancelJob(mock, context, jobId)), {
    jobId,
    state: "cancelled",
  });
  resolveChild(completed("another stale completion"));
  await Promise.resolve();
  const terminal = await waitFor(mock, context, jobId);
  assert.equal(terminal.details.state, "cancelled");
  assert.deepEqual(receipt.details.display, { label: "review task", elapsedMs: 72_000, waitedMs: 30_000 });
  assert.doesNotMatch(JSON.stringify(terminal.details), /stale completion/);
});

test("jobs share the eight-job capacity", async () => {
  const { mock, context } = await setup({ runChild: waitForCancellation });
  const jobIds: string[] = [];
  for (let index = 0; index < 8; index++) {
    const result = await spawnJob(mock, context, `Job ${index}`);
    jobIds.push(String(result.details.jobId));
  }
  await assert.rejects(() => spawnJob(mock, context, "Ninth"), /limit reached \(8\)/i);
  await Promise.all(jobIds.map((jobId) => cancelJob(mock, context, jobId)));
});

test("admits only 32 jobs from a parallel batch when the saved limit is 32", async () => {
  const { mock, context, settingsStore } = await setup({ runChild: waitForCancellation });
  await settingsStore.save("maxActiveJobs", 32, new AbortController().signal);
  await emit(mock, "session_start", { reason: "reload" }, context.ctx);

  const results = await Promise.allSettled(
    Array.from({ length: 33 }, (_, index) => spawnJob(mock, context, `Parallel job ${index}`)),
  );
  const jobIds = results.flatMap((result) =>
    result.status === "fulfilled" ? [String(result.value.details.jobId)] : [],
  );
  const errors = results.flatMap((result) => (result.status === "rejected" ? [String(result.reason)] : []));
  assert.equal(new Set(jobIds).size, 32);
  assert.deepEqual(errors, ["Error: Active subagent job limit reached (32)."]);
  const inspected = await tool(mock, "subagent_inspect").execute("inspect", {}, undefined, undefined, context.ctx);
  assert.ok(Array.isArray(inspected.details.jobs));
  assert.equal(inspected.details.jobs.length, 32);
});

test("broker startup failure leaves inspect available and prevents child launch", async () => {
  let launched = false;
  const { mock, context } = await setup({
    runChild: async () => {
      launched = true;
      return completed("unexpected");
    },
    createBroker: (onMessage) =>
      new MessageBroker({
        onMessage,
        createServer: () => {
          throw new Error("synthetic bind failure");
        },
      }),
  });
  const inspected = await tool(mock, "subagent_inspect").execute("inspect", {}, undefined, undefined, context.ctx);
  assert.deepEqual(inspected.details, { jobs: [], omitted: { jobs: 0 } });
  await assert.rejects(
    () => spawnJob(mock, context, "must not launch"),
    /messaging is unavailable.*synthetic bind failure/i,
  );
  assert.equal(launched, false);
});

test("session shutdown waits for child teardown without delivering stale completion", async () => {
  let aborted = false;
  let releaseTeardown!: () => void;
  const { mock, context } = await setup({
    runChild: ({ signal }) =>
      new Promise<ChildResult>((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            releaseTeardown = () => resolve(cancelled());
          },
          { once: true },
        );
      }),
  });
  await spawnJob(mock, context, "Old writer");
  await Promise.resolve();
  const shutdown = emit(mock, "session_shutdown", { reason: "reload" }, context.ctx);
  let shutdownSettled = false;
  void shutdown.then(() => {
    shutdownSettled = true;
  });
  await Promise.resolve();
  assert.equal(aborted, true);
  assert.equal(shutdownSettled, false);
  releaseTeardown();
  await shutdown;
  assert.equal(shutdownSettled, true);
  assert.equal(
    mock.sentMessages.some(
      (entry) => (entry.message as { customType?: string }).customType === "pi-subagents-completion",
    ),
    false,
  );
});

test("rejects a spawn validated across session replacement with the same context", async () => {
  let launches = 0;
  const { mock, context } = await setup({
    runChild: async (request) => {
      launches++;
      return waitForCancellation(request);
    },
  });
  const directory = mkdtempSync(path.join(os.tmpdir(), "pi-subagents-stale-spawn-"));
  const extensionPath = path.join(directory, "index.ts");
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const originalResolve = DefaultPackageManager.prototype.resolveExtensionSources;
  vi.spyOn(DefaultPackageManager.prototype, "resolveExtensionSources").mockImplementation(async function (
    this: DefaultPackageManager,
    sources,
    options,
  ) {
    if (sources[0] === extensionPath) {
      entered();
      await blocked;
    }
    return originalResolve.call(this, sources, options);
  });
  try {
    writeFileSync(extensionPath, "export default () => {};\n");
    const pending = tool(mock, "subagent_spawn").execute(
      "stale-spawn",
      { task: "old session", extensions: [{ path: extensionPath, tools: [] }] },
      undefined,
      undefined,
      context.ctx,
    );
    await started;
    try {
      await emit(mock, "session_start", { reason: "replacement" }, context.ctx);
    } finally {
      release();
    }
    await assert.rejects(pending, /session changed/i);
    assert.equal(launches, 0);
    const next = await spawnJob(mock, context, "new session");
    await Promise.resolve();
    assert.equal(launches, 1);
    await cancelJob(mock, context, String(next.details.jobId));
  } finally {
    release();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("session replacement cancels old jobs and permits a clean new session", async () => {
  const requests: ChildRequest[] = [];
  const { mock, context } = await setup({
    runChild: async (request) => {
      requests.push(request);
      return waitForCancellation(request);
    },
  });
  await spawnJob(mock, context, "Old session");
  await Promise.resolve();
  const oldClient = createBrokerClient(requests[0]?.communication as ChildRequest["communication"]);
  await emit(mock, "session_start", { reason: "new" }, context.ctx);
  assert.equal(requests[0]?.signal.aborted, true);
  await assert.rejects(() => oldClient.send({ recipient: "main", message: "stale session" }, undefined));
  const next = await spawnJob(mock, context, "New session");
  assert.equal(next.details.state, "queued");
});

async function setup(
  dependencies: SubagentsDependencies = {},
  mockOptions: Parameters<typeof createMockPi>[0] = {},
  contextOverrides: Record<string, unknown> = {},
) {
  const mock = createMockPi(mockOptions);
  const registeredModel = (contextOverrides.model ?? { provider: "test-provider", id: "test-model" }) as {
    provider: string;
    id: string;
  };
  const context = createMockContext({
    model: registeredModel,
    modelRegistry: {
      find: (provider: string, id: string) =>
        provider === registeredModel.provider && id === registeredModel.id ? registeredModel : undefined,
      getProviderAuthStatus: () => ({ configured: true, source: "environment" as const }),
      getRegisteredProviderIds: () => [],
    },
    ...contextOverrides,
  });
  const settingsDirectory = mkdtempSync(path.join(os.tmpdir(), "pi-subagents-test-settings-"));
  settingsDirectories.push(settingsDirectory);
  const settingsStore =
    dependencies.settingsStore ?? new SubagentSettingsStore(path.join(settingsDirectory, "pi-subagents.json"));
  subagents(mock.pi, { ...dependencies, settingsStore });
  await emit(mock, "session_start", { reason: "startup" }, context.ctx);
  activeSessions.push({ mock, context });
  return { mock, context, settingsStore };
}

async function emit(mock: Mock, event: string, payload: unknown, context: unknown): Promise<void> {
  for (const handler of mock.events.get(event) ?? []) await handler(payload, context);
}

function tool(mock: Mock, name: string): RegisteredTool {
  const registered = (mock.tools as unknown as RegisteredTool[]).find((candidate) => candidate.name === name);
  assert.ok(registered, `Missing tool ${name}`);
  return registered;
}

function modelResult(result: Awaited<ReturnType<RegisteredTool["execute"]>>) {
  const { display, ...metadata } = result.details;
  assert.ok(display);
  assert.equal(result.content[0]?.text, JSON.stringify(metadata, null, 2));
  return metadata;
}

function spawnJob(mock: Mock, context: Context, task: string) {
  return tool(mock, "subagent_spawn").execute("spawn", { task }, undefined, undefined, context.ctx);
}

function waitFor(mock: Mock, context: Context, jobId: string) {
  return tool(mock, "subagent_wait").execute("wait", { jobId }, undefined, undefined, context.ctx);
}

function cancelJob(mock: Mock, context: Context, jobId: string) {
  return tool(mock, "subagent_cancel").execute("cancel", { jobId }, undefined, undefined, context.ctx);
}

async function waitForCancellation(request: Pick<ChildRequest, "signal">): Promise<ChildResult> {
  await new Promise<void>((resolve) => request.signal.addEventListener("abort", () => resolve(), { once: true }));
  return cancelled();
}

function completed(result: string): ChildResult {
  return { state: "completed", result, limitations: [], truncated: false };
}

function identityTheme(): Theme {
  return {
    fg: (_role: string, text: string) => text,
  } as Theme;
}

function cancelled(): ChildResult {
  return {
    state: "cancelled",
    error: "cancelled",
    limitations: [],
    truncated: false,
  };
}

function providerVisibleDefinition(tool: RegisteredTool) {
  return {
    name: tool.name,
    label: tool.label,
    description: tool.description,
    promptSnippet: tool.promptSnippet,
    parameters: tool.parameters,
  };
}

function assertModelTextBounded(text: string): void {
  assert.ok(Buffer.byteLength(text, "utf8") <= MAX_MODEL_TEXT_BYTES);
  assert.ok(text.split("\n").length <= MAX_MODEL_TEXT_LINES);
  assert.match(text, /… \[truncated\]$/u);
}
