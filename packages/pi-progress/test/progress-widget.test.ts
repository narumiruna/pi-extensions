import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { test } from "vitest";
import {
  type ProgressStep,
  renderProgressWidget,
  sanitizeProgressStep,
  TOOL_NAME,
  validateProgressArguments,
  WIDGET_KEY,
} from "../src/progress-widget.js";
import { createContext, createHarness, identityTheme, setProgress, toolResultEntry } from "./progress-harness.js";

function renderedBody(current: ReturnType<typeof createContext>): readonly string[] | undefined {
  return current.widgets.at(-1)?.content?.(current.tui, identityTheme().theme).render(80);
}

test("registers the read and update tools with a strict steps-by-text update schema", () => {
  const harness = createHarness();
  const { tool } = harness;

  assert.deepEqual(
    harness.tools.map(({ name }) => name),
    ["update_progress", "get_progress"],
  );
  const read = harness.tools.find((entry) => entry.name === "get_progress");
  assert.ok(read);
  assert.deepEqual(JSON.parse(JSON.stringify(read.parameters)), {
    type: "object",
    properties: {},
    additionalProperties: false,
  });
  assert.equal(tool.name, "update_progress");
  assert.equal(tool.label, "Progress");
  assert.equal(
    tool.description,
    "Replace the current session progress state with the complete supplied steps using update_progress. Keep at most one step in_progress; send an empty steps array only to intentionally clear the state.",
  );
  assert.equal(tool.promptSnippet, "Show users what has been done, what is happening now, and what is planned next");
  assert.deepEqual(tool.promptGuidelines, [
    "Use update_progress for multi-step work when meaningful progress changes; skip simple tasks and avoid redundant updates.",
    "Report actual progress. Use blocked when work depends on an external action or condition, include what is needed to continue in the step text, and do not mark blocked work completed.",
    "Progress reporting does not prescribe the workflow or require tool calls before work or replies.",
  ]);
  const guidance = [tool.description, tool.promptSnippet, ...tool.promptGuidelines].join("\n");
  for (const removedObligation of [
    "whenever actual step state changes",
    "before starting it",
    "as soon as it finishes",
    "revise the steps before continuing",
    "Before a progress report or final response",
    "when no tracked work remains",
  ]) {
    assert.equal(guidance.includes(removedObligation), false, removedObligation);
  }

  const parameters = tool.parameters as {
    additionalProperties?: boolean;
    required?: string[];
    properties?: Record<string, unknown>;
  };
  assert.equal(parameters.additionalProperties, false);
  assert.deepEqual(parameters.required, ["steps"]);
  assert.deepEqual(Object.keys(parameters.properties ?? {}), ["steps"]);
  const stepsSchema = parameters.properties?.steps as {
    maxItems?: number;
    items?: { additionalProperties?: boolean; required?: string[]; properties?: Record<string, unknown> };
  };
  assert.equal(stepsSchema.maxItems, 50);
  assert.equal(stepsSchema.items?.additionalProperties, false);
  assert.deepEqual(stepsSchema.items?.required, ["text", "status"]);
  assert.deepEqual(Object.keys(stepsSchema.items?.properties ?? {}), ["text", "status"]);
  assert.deepEqual(stepsSchema.items?.properties?.text, {
    description: "A concise, action-oriented step (at most 503 grapheme clusters)",
    type: "string",
    minLength: 1,
  });
  assert.deepEqual(stepsSchema.items?.properties?.status, {
    type: "string",
    enum: ["pending", "in_progress", "completed", "blocked"],
    description: "The step's current status",
  });
});

test("validates canonical progress input and rejects every invalid invariant", () => {
  const cases: [unknown, RegExp][] = [
    [null, /object containing only a steps array.*resubmit the complete steps array/iu],
    [{}, /object containing only a steps array/iu],
    [{ steps: [], extra: true }, /containing only a steps array/iu],
    [{ steps: "no" }, /steps must be an array/iu],
    [{ steps: Array.from({ length: 51 }, () => ({ text: "x", status: "pending" })) }, /maximum is 50/iu],
    [{ steps: [null] }, /item 1 must be an object/iu],
    [{ steps: [{ text: "x", status: "pending", extra: true }] }, /unsupported field/iu],
    [{ steps: [{ text: 1, status: "pending" }] }, /text must be a string/iu],
    [{ steps: [{ text: " \n ", status: "pending" }] }, /non-whitespace text/iu],
    [{ steps: [{ text: "x", status: "unknown" }] }, /status must be/iu],
    [{ steps: [{ text: "x", status: "blocked", reason: " " }] }, /unsupported field/iu],
    [{ steps: [{ text: "x", status: "blocked", reason: "x".repeat(201) }] }, /unsupported field/iu],
    [{ steps: [{ text: "x", status: "pending", reason: "not allowed" }] }, /unsupported field/iu],
    [
      {
        steps: [
          { text: "one", status: "in_progress" },
          { text: "two", status: "in_progress" },
        ],
      },
      /at most one in_progress/iu,
    ],
  ];
  for (const [input, pattern] of cases) assert.throws(() => validateProgressArguments(input), pattern);

  const text = "e\u0301".repeat(151);
  assert.deepEqual(validateProgressArguments({ steps: [{ text, status: "blocked" }] }), {
    steps: [{ text, status: "blocked" }],
  });
  assert.throws(
    () => validateProgressArguments({ steps: [{ text: "e\u0301".repeat(504), status: "pending" }] }),
    /text exceeds 503/iu,
  );
  assert.deepEqual(validateProgressArguments({ steps: [] }), { steps: [] });
});

test("writes only version 5 Progress details, updates the widget, and clears state", async () => {
  const harness = createHarness();
  const current = createContext();
  await harness.emit("session_start", current.ctx);
  assert.deepEqual(current.notifications, []);

  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(
    harness.tool.execute("progress-call", { steps: [] }, cancelled.signal, undefined, current.ctx),
    /aborted/iu,
  );

  const steps: ProgressStep[] = [
    { text: "task 1", status: "completed" },
    { text: "task 2", status: "in_progress" },
    { text: "task 3 — approval", status: "blocked" },
  ];
  const result = await setProgress(harness, current.ctx, steps);
  assert.equal(result.content[0]?.text, "Progress updated: 1 of 3 complete; 1 in progress; 1 blocked.");
  assert.deepEqual(result.details, { version: 5, steps });
  assert.equal("todos" in result.details, false);
  const firstDetailStep = result.details.steps[0];
  assert.ok(firstDetailStep);
  assert.equal("step" in firstDetailStep, false);
  assert.deepEqual(renderedBody(current), [
    `─ ▾ Progress · ⚠ 1 blocked · 1/3 complete ${"─".repeat(38)}`,
    "✓ task 1",
    "▶ task 2",
    "⚠ task 3 — approval",
  ]);
  assert.equal(current.widgets.at(-1)?.key, "progress");

  const cleared = await setProgress(harness, current.ctx, []);
  assert.equal(cleared.content[0]?.text, "Progress cleared.");
  assert.deepEqual(cleared.details, { version: 5, steps: [] });
  assert.deepEqual(current.widgets.at(-1), { key: WIDGET_KEY, content: undefined, options: undefined });
});

test("restores every supported historical result contract", async () => {
  const cases: Array<{ name: string; toolName: string; details: unknown; expected: string }> = [
    {
      name: "canonical v5",
      toolName: "update_progress",
      details: { version: 5, steps: [{ text: "canonical — approval", status: "blocked" }] },
      expected: "⚠ canonical — approval",
    },
    {
      name: "historical v4",
      toolName: "update_progress",
      details: { version: 4, steps: [{ text: "canonical", status: "blocked", reason: "approval" }] },
      expected: "⚠ canonical — approval",
    },
    {
      name: "todo v3",
      toolName: "update_todo_list",
      details: { version: 3, todos: [{ step: "todo three", status: "blocked", reason: "approval" }] },
      expected: "⚠ todo three — approval",
    },
    {
      name: "todo v2",
      toolName: "update_todo_list",
      details: { version: 2, todos: [{ step: "todo two", status: "in_progress" }] },
      expected: "▶ todo two",
    },
    {
      name: "widget v2",
      toolName: "todo_widget",
      details: { version: 2, todos: [{ step: "widget two", status: "in_progress" }] },
      expected: "▶ widget two",
    },
    {
      name: "todo v1",
      toolName: "update_todo_list",
      details: { version: 1, items: [{ text: "todo one", status: "pending" }] },
      expected: "○ todo one",
    },
    {
      name: "widget v1",
      toolName: "todo_widget",
      details: { version: 1, items: [{ text: "widget one", status: "pending" }] },
      expected: "○ widget one",
    },
  ];

  for (const fixture of cases) {
    const harness = createHarness();
    const current = createContext({ branch: [toolResultEntry(fixture.details, fixture.toolName)] });
    await harness.emit("session_start", current.ctx);
    assert.equal(renderedBody(current)?.at(-1), fixture.expected, fixture.name);
  }
});

test("tree navigation reconstructs only the active branch and accepts valid clears", async () => {
  const branch = [
    toolResultEntry(
      { version: 3, todos: [{ step: "first branch", status: "in_progress" }] },
      "update_todo_list",
      "first",
    ),
  ];
  const harness = createHarness();
  const current = createContext({ branch });
  await harness.emit("session_start", current.ctx);
  assert.equal(renderedBody(current)?.at(-1), "▶ first branch");

  branch.splice(
    0,
    branch.length,
    toolResultEntry({ version: 2, todos: [{ step: "sibling branch", status: "completed" }] }, "todo_widget", "sibling"),
  );
  await harness.emit("session_tree", current.ctx);
  assert.equal(renderedBody(current)?.at(-1), "✓ sibling branch");

  branch.push(toolResultEntry({ version: 4, steps: [] }, TOOL_NAME, "clear", "sibling"));
  await harness.emit("session_tree", current.ctx);
  assert.equal(current.widgets.at(-1)?.content, undefined);
});

test("historical clears replace stale state", async () => {
  const clears = [
    { toolName: "update_progress", details: { version: 5, steps: [] } },
    { toolName: "update_progress", details: { version: 4, steps: [] } },
    { toolName: "update_todo_list", details: { version: 3, todos: [] } },
    { toolName: "update_todo_list", details: { version: 2, todos: [] } },
    { toolName: "todo_widget", details: { version: 2, todos: [] } },
    { toolName: "update_todo_list", details: { version: 1, items: [] } },
    { toolName: "todo_widget", details: { version: 1, items: [] } },
  ];
  for (const fixture of clears) {
    const branch = [
      toolResultEntry({ version: 4, steps: [{ text: "stale", status: "pending" }] }, TOOL_NAME, "valid"),
      toolResultEntry(fixture.details, fixture.toolName, "clear", "valid"),
    ];
    const harness = createHarness();
    const current = createContext({ branch });
    await harness.emit("session_start", current.ctx);
    assert.equal(current.widgets.at(-1)?.content, undefined);
  }
});

test("ignores malformed, unrelated, errored, and unsupported historical snapshots", async () => {
  const invalidFixtures: Array<{ name: string; toolName: string; details: unknown; isError?: boolean }> = [
    { name: "wrong tool", toolName: "other", details: { version: 4, steps: [{ text: "bad", status: "pending" }] } },
    { name: "progress v3", toolName: TOOL_NAME, details: { version: 3, todos: [{ step: "bad", status: "pending" }] } },
    {
      name: "todo v4",
      toolName: "update_todo_list",
      details: { version: 4, steps: [{ text: "bad", status: "pending" }] },
    },
    {
      name: "widget v3",
      toolName: "todo_widget",
      details: { version: 3, todos: [{ step: "bad", status: "pending" }] },
    },
    {
      name: "shape mismatch",
      toolName: "update_todo_list",
      details: { version: 2, items: [{ text: "bad", status: "pending" }] },
    },
    { name: "extra detail", toolName: TOOL_NAME, details: { version: 4, steps: [], extra: true } },
    {
      name: "extra item",
      toolName: TOOL_NAME,
      details: { version: 4, steps: [{ text: "bad", status: "pending", extra: true }] },
    },
    { name: "empty text", toolName: TOOL_NAME, details: { version: 4, steps: [{ text: " ", status: "pending" }] } },
    {
      name: "oversized text",
      toolName: TOOL_NAME,
      details: { version: 4, steps: [{ text: "x".repeat(301), status: "pending" }] },
    },
    {
      name: "blocked without reason",
      toolName: TOOL_NAME,
      details: { version: 4, steps: [{ text: "bad", status: "blocked" }] },
    },
    {
      name: "v2 blocked",
      toolName: "update_todo_list",
      details: { version: 2, todos: [{ step: "bad", status: "blocked" }] },
    },
    {
      name: "multiple active",
      toolName: TOOL_NAME,
      details: {
        version: 4,
        steps: [
          { text: "one", status: "in_progress" },
          { text: "two", status: "in_progress" },
        ],
      },
    },
    {
      name: "errored",
      toolName: TOOL_NAME,
      details: { version: 4, steps: [{ text: "bad", status: "pending" }] },
      isError: true,
    },
  ];

  for (const fixture of invalidFixtures) {
    const branch = [
      toolResultEntry({ version: 4, steps: [{ text: "valid", status: "pending" }] }, TOOL_NAME, "valid"),
      toolResultEntry(fixture.details, fixture.toolName, "invalid", "valid", fixture.isError),
    ];
    const harness = createHarness();
    const current = createContext({ branch });
    await harness.emit("session_start", current.ctx);
    assert.equal(renderedBody(current)?.at(-1), "○ valid", fixture.name);
  }
});

test("get_progress returns the full snapshot without changing progress, history or widget visibility", async () => {
  const harness = createHarness();
  const current = createContext();
  await harness.emit("session_start", current.ctx);
  assert.deepEqual(await harness.getProgress(current.ctx), { steps: [] });
  const steps: ProgressStep[] = [
    { text: "already done", status: "completed" },
    { text: 'check "CSV"\n輸出', status: "in_progress" },
    { text: "waiting for approval", status: "blocked" },
    { text: "next", status: "pending" },
  ];
  const saved = await setProgress(harness, current.ctx, steps);
  current.branch.push(toolResultEntry(saved.details));
  const widgetCount = current.widgets.length;
  const renders = current.renderRequests;
  assert.deepEqual(await harness.getProgress(current.ctx), { steps });
  assert.deepEqual(await harness.getProgress(current.ctx), { steps });
  assert.equal(current.widgets.length, widgetCount);
  assert.equal(current.renderRequests, renders);
  const cleared = await setProgress(harness, current.ctx, []);
  current.branch.push(toolResultEntry(cleared.details, undefined, "clear", "tool-result"));
  assert.deepEqual(await harness.getProgress(current.ctx), { steps: [] });
  assert.deepEqual(harness.entries, []);
  await harness.emit("session_shutdown", current.ctx);
});

test("get_progress rejects cancelled calls and cannot read a replacement session", async () => {
  const harness = createHarness();
  const previous = createContext();
  const current = createContext();
  await harness.emit("session_start", previous.ctx);
  await harness.emit("session_start", current.ctx);
  await setProgress(harness, current.ctx, [{ text: "private", status: "pending" }]);
  await assert.rejects(harness.getProgress(previous.ctx), /session changed/u);
  await assert.rejects(harness.getProgress(current.ctx, AbortSignal.abort()), { name: "AbortError" });
  await harness.emit("session_shutdown", current.ctx);
  await assert.rejects(harness.getProgress(current.ctx), /session changed/u);
});

test("renders Progress terminology, sanitizes hostile text, and bounds every line", () => {
  const hostile = "safe\u001b]8;;https://evil\u0007link\u001b]8;;\u0007\n界界\u202e";
  assert.equal(sanitizeProgressStep(hostile), "safelink 界界");
  const { theme, calls } = identityTheme();
  const steps: ProgressStep[] = [
    { text: "done", status: "completed" },
    { text: hostile, status: "in_progress" },
    { text: "blocked — approval\u202e", status: "blocked" },
  ];
  const before = structuredClone(steps);
  for (const width of [0, 1, 2, 6, 80]) {
    const lines = renderProgressWidget(steps, theme, width);
    assert.equal(lines[0], "─".repeat(width));
    for (const line of lines) assert.ok(visibleWidth(line) <= width);
    const unsafe = [`${String.fromCharCode(0x1b)}]`, String.fromCharCode(0x07), String.fromCodePoint(0x202e)];
    assert.equal(
      lines.some((line) => unsafe.some((sequence) => line.includes(sequence))),
      false,
    );
  }
  assert.deepEqual(steps, before);
  assert.ok(calls.some(([kind, role]) => kind === "fg" && role === "borderMuted"));
  assert.deepEqual(renderProgressWidget([{ text: "work", status: "pending" }], theme, 80), [
    "─".repeat(80),
    "Progress · 0/1 complete",
    "○ work",
  ]);
});

test("clears the exact widget key on replacement and shutdown and avoids headless widgets", async () => {
  const harness = createHarness();
  const previous = createContext();
  await harness.emit("session_start", previous.ctx);
  await setProgress(harness, previous.ctx, [{ text: "old", status: "in_progress" }]);

  const current = createContext();
  await harness.emit("session_start", current.ctx);
  assert.deepEqual(previous.widgets.at(-1), { key: WIDGET_KEY, content: undefined, options: undefined });
  await setProgress(harness, current.ctx, [{ text: "current", status: "in_progress" }]);
  const currentWidgetCount = current.widgets.length;
  await harness.emit("session_shutdown", previous.ctx);
  assert.equal(current.widgets.length, currentWidgetCount);
  await assert.rejects(setProgress(harness, previous.ctx, [{ text: "stale", status: "pending" }]), /session changed/u);
  await harness.emit("session_shutdown", current.ctx);
  assert.deepEqual(current.widgets.at(-1), { key: WIDGET_KEY, content: undefined, options: undefined });

  for (const mode of ["print", "json"] as const) {
    const headlessHarness = createHarness();
    const headless = createContext({ mode });
    await headlessHarness.emit("session_start", headless.ctx);
    const result = await setProgress(headlessHarness, headless.ctx, [{ text: "headless", status: "pending" }]);
    assert.equal(result.details.steps[0]?.text, "headless");
    assert.equal(headless.widgets.length, 0);
    assert.equal(headless.notifications.length, 0);
  }
});
