import assert from "node:assert/strict";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { type Component, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { HorizontalRule } from "@narumitw/pi-tui-kit";
import { test, vi } from "vitest";
import {
  clearPlanModeUi,
  planModeStatusText,
  sanitizePlanModeWidgetLine,
  updatePlanModeUi,
} from "../src/presentation.js";
import type { PlanModeState } from "../src/state.js";
import { createMockWidget, widgetClick } from "./widget-support.js";

const divider = (width: number, summary?: string, collapsed = false) =>
  new HorizontalRule({
    label: `${collapsed ? "▸" : "▾"} Plan mode${summary ? ` · ${summary}` : ""}`,
    labelAlignment: "left",
  }).render(width)[0];

test.each([0, 1, 2, 12, 80, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0.5, 12.9])(
  "keeps the editor divider and sanitized compact rows bounded at width %s",
  (width) => {
    const normalized = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
    const setWidget = vi.fn();
    const ctx = { mode: "tui", ui: { setWidget, setStatus: vi.fn() } } as unknown as ExtensionContext;
    const names = ["\u001b[31m界界\u001b[0m\ne\u0301\u202e"];
    updatePlanModeUi(ctx, { enabled: true, awaitingAction: false }, { ...defaults, toolNames: () => names });
    const lines = createMockWidget(setWidget.mock.calls[0]?.[1]).render(width);
    assert.equal(lines[0], divider(normalized, "Planning"));
    assert.ok(lines.every((line) => visibleWidth(line) <= normalized));
    assert.equal(names[0], "\u001b[31m界界\u001b[0m\ne\u0301\u202e");
    if (normalized === 0) assert.ok(lines.every((line) => line === ""));
    else if (normalized < 16) assert.equal(lines[1], truncateToWidth("  Files read-only", normalized, ""));
    else assert.equal(lines[1], "  Files read-only · Allowed: 界界 e\u0301 · Questionnaires enabled");
  },
);

const tools = { toolNames: () => ["bash", "read"], toolSummary: () => "Read tools only" };
const defaults = { ...tools, interactionShortcut: "shift+ctrl+s" } as const;

const widgetStates: Array<{
  state: PlanModeState;
  status: string;
  summary: string;
  namedBody: string[];
  body: string[];
}> = [
  {
    state: { enabled: true, awaitingAction: false },
    status: "plan active",
    summary: "Planning",
    namedBody: [
      "  Files read-only · Allowed: bash, read · Questionnaires enabled",
      "  Ctrl+Shift+S  Free discussion    /plan  Menu when idle",
    ],
    body: [
      "Plan mode: planning",
      "Read tools only",
      "Finish with plan_mode_complete when decision-ready.",
      "Use /plan to switch to free discussion.",
    ],
  },
  {
    state: { enabled: true, awaitingAction: true, latestPlan: "A proposed plan" },
    status: "plan ready",
    summary: "Ready",
    namedBody: [
      "  Files read-only · Questionnaires enabled",
      "  /plan  Implement, save, revise or exit    Ctrl+Shift+S  Free discussion",
    ],
    body: [
      "Proposed plan ready",
      "Use /plan to implement, save, revise, or exit Plan mode.",
      "Use /plan to switch to free discussion.",
    ],
  },
  {
    state: { enabled: true, awaitingAction: false, interactionMode: "discussion" },
    status: "plan discussion",
    summary: "Free discussion",
    namedBody: [
      "  Files read-only · Allowed: bash, read · Questionnaires paused",
      "  Ctrl+Shift+S  Enable questionnaires    /plan  Menu when idle",
    ],
    body: [
      "Plan mode: free discussion",
      "Read tools only",
      "Plain-text questions are allowed; questionnaires are paused.",
      "Use /plan to enable questionnaires.",
    ],
  },
  {
    state: { enabled: true, awaitingAction: false, interactionMode: "discussion", latestPlan: "Ready" },
    status: "plan ready",
    summary: "Ready · Free discussion",
    namedBody: [
      "  Files read-only · Questionnaires paused",
      "  /plan  Implement, save, revise or exit    Ctrl+Shift+S  Enable questionnaires",
    ],
    body: [
      "Proposed plan ready",
      "Plan mode: free discussion",
      "Use /plan to implement, save, revise, or exit Plan mode.",
      "Use /plan to enable questionnaires.",
    ],
  },
  {
    state: { enabled: false, awaitingAction: false, savedPlan: { plan: "Saved", source: "plan_mode_complete" } },
    status: "plan saved",
    summary: "Saved",
    namedBody: ["  /plan  Show, implement or clear"],
    body: ["Plan saved for later", "Use /plan to show, implement, or clear it."],
  },
  {
    state: {
      enabled: false,
      awaitingAction: false,
      activeImplementation: { id: "plan", plan: "Active", source: "plan_mode_complete", startedAt: 0 },
    },
    status: "plan implementing",
    summary: "Implementation active",
    namedBody: ["  /plan  Show, replace or clear"],
    body: ["Implementation plan active", "Use /plan to show, replace, or clear it."],
  },
];

test.each(widgetStates)("publishes exact rows for $status", ({ state, status, summary, namedBody, body }) => {
  for (const mode of ["tui", "rpc"] as const) {
    const setWidget = vi.fn();
    const setStatus = vi.fn();
    const ctx = { mode, hasUI: true, ui: { setWidget, setStatus } } as unknown as ExtensionContext;
    updatePlanModeUi(ctx, state, defaults);
    assert.deepEqual(setStatus.mock.calls, [["plan-mode", status]]);
    assert.equal(setWidget.mock.calls.length, 1);
    const [key, content, options] = setWidget.mock.calls[0] ?? [];
    assert.equal(key, "plan-mode-plan");
    assert.equal(options, undefined, "retain default above-editor placement");
    if (mode === "tui") {
      const factory = content as (_tui: unknown, theme: Theme) => Component;
      let color = "\u001b[31m";
      const fg = vi.fn((_role: string, text: string) => `${color}${text}\u001b[0m`);
      const component = factory({}, { fg } as unknown as Theme);
      for (const width of [80, 0, 1, 12, 80]) {
        const lines = component.render(width);
        assert.ok(lines.every((line) => visibleWidth(line) <= width));
        if (width === 0) assert.ok(lines.every((line) => line === ""));
        else {
          assert.equal(stripTerminalSequences(lines[0] ?? ""), stripTerminalSequences(divider(width, summary) ?? ""));
          if (width > 2) assert.ok(fg.mock.calls.some(([role]) => role === "borderMuted"));
        }
      }
      assert.deepEqual(component.render(80).slice(1).map(stripTerminalSequences), namedBody);
      assert.ok(fg.mock.calls.some(([role, text]) => role === "accent" && text === "/plan"));
      assert.ok(fg.mock.calls.some(([role]) => role === "muted"));
      if (state.enabled) assert.ok(fg.mock.calls.some(([role, text]) => role === "text" && text === "Files read-only"));
      color = "\u001b[32m";
      component.invalidate();
      const recolored = component.render(80);
      assert.equal(stripTerminalSequences(recolored[0] ?? ""), divider(80, summary));
      assert.ok(recolored.every((line) => line.includes(color) && !line.includes("\u001b[31m")));
      assert.deepEqual(recolored.slice(1).map(stripTerminalSequences), namedBody);
      assert.equal(setWidget.mock.calls.length, 1);
    } else {
      assert.deepEqual(content, body, "non-TUI publication stays plain and unframed");
    }
    clearPlanModeUi(ctx);
    clearPlanModeUi(ctx);
    assert.deepEqual(setWidget.mock.calls.slice(1), [
      ["plan-mode-plan", undefined],
      ["plan-mode-plan", undefined],
    ]);
    assert.deepEqual(setStatus.mock.calls.slice(1), [
      ["plan-mode", undefined],
      ["plan-mode", undefined],
    ]);
    updatePlanModeUi(ctx, { enabled: false, awaitingAction: false }, tools);
    assert.deepEqual(setWidget.mock.calls.at(-1), ["plan-mode-plan", undefined]);
  }
});

test.each(widgetStates)("uses reduced row heights for $summary", ({ state, summary, namedBody }) => {
  const setWidget = vi.fn();
  const ctx = { mode: "tui", hasUI: true, ui: { setWidget, setStatus: vi.fn() } } as unknown as ExtensionContext;
  const widgetState = { collapsed: false };
  updatePlanModeUi(ctx, state, { ...defaults, widgetState });
  const component = createMockWidget(setWidget.mock.calls[0]?.[1]);
  for (const width of [80, 120]) {
    const expanded = [divider(width, summary), ...namedBody];
    const height = expanded.length;
    assert.deepEqual(component.render(width), expanded);
    assert.equal(widgetClick(component, width - 1, height, height, width), undefined);
    assert.deepEqual(widgetClick(component, width - 1, height - 1, height, width), { handled: true, render: true });
    assert.deepEqual(component.render(width), [divider(width, summary, true)]);
    assert.deepEqual(widgetClick(component, 0, 0, 1, width), { handled: true, render: true });
    assert.deepEqual(component.render(width), expanded);
  }
  component.dispose?.();
  assert.equal(widgetClick(component, 0, 0, 1), undefined);
  assert.equal(widgetState.collapsed, false);
});

test("snapshots the policy names and draft exception only while planning", () => {
  const setWidget = vi.fn();
  const ctx = { mode: "tui", ui: { setWidget, setStatus: vi.fn() } } as unknown as ExtensionContext;
  const state: PlanModeState = { enabled: true, awaitingAction: false };
  const names = ["bash", "read"];
  const options = { ...defaults, toolNames: vi.fn(() => names), toolSummary: vi.fn(), managedDraft: true };
  updatePlanModeUi(ctx, state, options);
  names.push("late");
  state.latestPlan = "Ready";
  updatePlanModeUi(ctx, state, options);
  assert.equal(options.toolNames.mock.calls.length, 1);
  assert.equal(options.toolSummary.mock.calls.length, 0);
  const [planning, ready] = setWidget.mock.calls.map(([, factory]) => createMockWidget(factory).render(80));
  assert.equal(planning?.[1], "  Managed draft only · Allowed: bash, read · Questionnaires enabled");
  assert.equal(ready?.[1], "  Files read-only · Questionnaires enabled");
});

test("wraps between groups at 40 columns without losing either action", () => {
  const setWidget = vi.fn();
  const ctx = { mode: "tui", ui: { setWidget, setStatus: vi.fn() } } as unknown as ExtensionContext;
  const state = { enabled: true, awaitingAction: false, interactionMode: "discussion" } as const;
  updatePlanModeUi(ctx, state, defaults);
  updatePlanModeUi(ctx, { ...state, latestPlan: "Ready" }, defaults);
  const [planning, ready] = setWidget.mock.calls.map(([, factory]) => createMockWidget(factory).render(40).slice(1));
  assert.deepEqual(planning, [
    "  Files read-only · Allowed: bash, read",
    "  Questionnaires paused",
    "  Ctrl+Shift+S  Enable questionnaires",
    "  /plan  Menu when idle",
  ]);
  assert.deepEqual(ready, [
    "  Files read-only",
    "  Questionnaires paused",
    "  /plan  Implement, save, revise or exit",
    "  Ctrl+Shift+S  Enable questionnaires",
  ]);
});

test.each([
  { names: [], expected: "none" },
  { names: ["界".repeat(15)], expected: "1 tool" },
  { names: ["read", "界".repeat(11), "bash", "find"], expected: "read +3" },
  { names: ["read", "界".repeat(10), "bash", "find"], expected: `read, ${"界".repeat(10)} +2` },
  { names: ["\u001b[31me\u0301\u001b[0m\n界\u202e", "read"], expected: "e\u0301 界, read" },
])("shows only whole sanitized names or a count: $expected", ({ names, expected }) => {
  const setWidget = vi.fn();
  const ctx = { mode: "tui", ui: { setWidget, setStatus: vi.fn() } } as unknown as ExtensionContext;
  updatePlanModeUi(ctx, { enabled: true, awaitingAction: false }, { ...defaults, toolNames: () => names });
  const factory = setWidget.mock.calls[0]?.[1];
  const fg = vi.fn((_role: string, text: string) => `\u001b[32m${text}\u001b[0m`);
  const component: Component = factory({}, { fg });
  for (let width = 0; width <= 40; width++) {
    const lines = component.render(width);
    assert.ok(lines.every((line) => visibleWidth(line) <= width));
    if (width === 40) assert.ok(lines.map(stripTerminalSequences).join("\n").includes(`Allowed: ${expected}`));
  }
  assert.ok(fg.mock.calls.some(([role, text]) => role === "muted" && text === `Allowed: ${expected}`));
});

test.each(["print", "json"] as const)("keeps existing no-op status adapters without custom UI in %s mode", (mode) => {
  const setWidget = vi.fn();
  const setStatus = vi.fn();
  const ctx = { mode, hasUI: false, ui: { setWidget, setStatus } } as unknown as ExtensionContext;
  updatePlanModeUi(ctx, { enabled: true, awaitingAction: false, interactionMode: "discussion" }, defaults);
  clearPlanModeUi(ctx);
  assert.equal(setWidget.mock.calls.length, 2);
  assert.deepEqual(setWidget.mock.calls[0]?.[1], [
    "Plan mode: free discussion",
    "Read tools only",
    "Plain-text questions are allowed; questionnaires are paused.",
    "Use /plan to enable questionnaires.",
  ]);
  assert.deepEqual(setWidget.mock.calls[1], ["plan-mode-plan", undefined]);
  assert.deepEqual(setStatus.mock.calls, [
    ["plan-mode", "plan discussion"],
    ["plan-mode", undefined],
  ]);
});

test.each([undefined, "questions", "discussion"] as const)(
  "shows the menu fallback and any registered key in %s mode",
  (interactionMode) => {
    for (const latestPlan of [undefined, "Ready plan"]) {
      for (const mode of ["tui", "rpc"] as const) {
        const setWidget = vi.fn();
        const ctx = { mode, hasUI: true, ui: { setWidget, setStatus: vi.fn() } } as unknown as ExtensionContext;
        const action = interactionMode === "discussion" ? "enable questionnaires" : "switch to free discussion";
        for (const [shortcut, platform, label] of [
          [undefined, "darwin", undefined],
          ["shift+ctrl+s", "darwin", "Ctrl+Shift+S"],
          ["alt+s", "darwin", "Option+S (requires Meta)"],
          ["alt+s", "linux", "Alt+S"],
        ] as const) {
          setWidget.mockClear();
          updatePlanModeUi(
            ctx,
            { enabled: true, awaitingAction: false, interactionMode, latestPlan },
            { ...tools, interactionShortcut: shortcut, platform },
          );
          const content = setWidget.mock.calls[0]?.[1];
          const body = typeof content === "function" ? createMockWidget(content).render(100) : content;
          if (mode === "rpc") {
            assert.equal(body.at(-1), `Use /plan to ${action}.`);
            continue;
          }
          const toggle = interactionMode === "discussion" ? "Enable questionnaires" : "Free discussion";
          const menu = "/plan  Implement, save, revise or exit";
          const key = `${label}  ${toggle}`;
          const planning = label ? `${key}    /plan  Menu when idle` : `/plan  ${toggle} when idle`;
          assert.equal(body.at(-1), latestPlan ? `  ${menu}    ${label ? key : toggle}` : `  ${planning}`);
          if (platform === "darwin" && shortcut === "alt+s") {
            const narrow = createMockWidget(content).render(40).join("\n");
            assert.ok(narrow.includes("Option+S (requires Meta)"));
            assert.ok(narrow.includes(toggle));
            assert.ok(narrow.includes("/plan"));
          }
        }
      }
    }
  },
);

test("status text describes discussion, readiness, and restrictions without an inactive key hint", () => {
  for (const latestPlan of [undefined, "Ready plan"]) {
    const state: PlanModeState = { enabled: true, awaitingAction: false, interactionMode: "discussion", latestPlan };
    const text = planModeStatusText(state, () => "Read tools only");
    assert.match(text, /Free discussion is active; questionnaires are paused and plain-text questions are allowed/);
    assert.match(text, /File edits remain blocked\. Read tools only/);
    assert.equal(text.includes("Alt+S"), false);
    assert.equal(text.includes("Use /plan"), false);
    assert.equal(text.includes("A proposed plan is ready"), latestPlan !== undefined);
  }
  const state = { enabled: true, awaitingAction: false };
  assert.match(
    planModeStatusText(state, () => "read only"),
    /Explore, ask, and finish with plan_mode_complete when decision-ready\./u,
  );
  assert.equal(
    planModeStatusText(state, () => "read only"),
    planModeStatusText({ ...state, interactionMode: "questions" }, () => "read only"),
  );
});

test("sanitizes terminal and bidi controls before truncating Plan mode content", () => {
  const hostile = "safe\u001b]8;;https://evil\u0007link\u001b]8;;\u0007\n界界\u202e";
  assert.equal(sanitizePlanModeWidgetLine(hostile), "safelink 界界");
});
