import "../../../test/mock-run-editor.js";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, visibleWidth } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import { createCustomSelectorHarness, createMockContext, createMockPi } from "../../../test/support.js";
import { GoalCommandController } from "../src/commands.js";
import { createGoal, GoalRuntime } from "../src/runtime.js";
import { DEFAULT_GOAL_SETTINGS, type GoalSettings, readGoalSettings } from "../src/settings.js";
import { applyGoalSettings, parseGoalLimit, showGoalSettings } from "../src/settings-ui.js";
import {
  continuationMessages,
  requireGoalTool,
  requireLastGoal,
  settingsPath,
  startGoalForTest,
} from "./support/goal-fixture.js";

initTheme("dark", false);

function runtime() {
  const mock = createMockPi({ activeTools: ["read"] });
  const state = new GoalRuntime(mock.pi);
  state.settings = structuredClone(DEFAULT_GOAL_SETTINGS);
  return state;
}

test("goal setting custom limits accept only safe whole numbers greater than zero", () => {
  assert.equal(parseGoalLimit("40"), 40);
  assert.equal(parseGoalLimit(" 25 "), 25);
  for (const invalid of ["", "0", "-1", "1.5", "Unlimited", "off", "many", String(Number.MAX_SAFE_INTEGER + 1)]) {
    assert.equal(parseGoalLimit(invalid), undefined);
  }
});

test("applyGoalSettings saves before committing runtime settings and enforces lower limits", () => {
  const state = runtime();
  let saved: GoalSettings | undefined;
  let enforced = 0;
  state.enforceAutomaticTurnLimit = () => {
    enforced++;
    return false;
  };
  const next: GoalSettings = {
    ...structuredClone(DEFAULT_GOAL_SETTINGS),
    continuationLimits: { automaticTurns: 10, noProgressTurns: 2 },
  };
  const context = createMockContext();

  applyGoalSettings(state as never, next, context.ctx, {
    save(settings: GoalSettings) {
      saved = structuredClone(settings);
    },
  });

  assert.deepEqual(saved, next);
  assert.deepEqual(state.settings, next);
  assert.equal(enforced, 1);
});

test("applyGoalSettings restores runtime settings when persistence fails", () => {
  const state = runtime();
  const next: GoalSettings = {
    ...structuredClone(DEFAULT_GOAL_SETTINGS),
    rpc: { enabled: true },
  };
  const context = createMockContext();

  assert.throws(
    () =>
      applyGoalSettings(state as never, next, context.ctx, {
        save() {
          throw new Error("disk full");
        },
      }),
    /disk full/,
  );
  assert.deepEqual(state.settings, DEFAULT_GOAL_SETTINGS);
});

test.for(["keep", "pause", "replace", "cancel", "no timer"] as const)(
  "settings rollback preserves only the original post-compaction dispatch: %s",
  (action, t) => {
    vi.useFakeTimers();
    t.onTestFinished(() => {
      vi.useRealTimers();
    });
    const mock = createMockPi({ activeTools: ["goal_complete", "goal_blocked", "goal_wait"] });
    const state = new GoalRuntime(mock.pi);
    const sessionManager = { getBranch: () => [] };
    const { ctx } = createMockContext({ sessionManager });
    const goal = createGoal("finish", undefined, 0);
    goal.automaticModelTurns = 2;
    state.activeGoal = goal;
    assert.ok(state.acquireWorkflow(sessionManager));
    assert.ok(state.requestContinuation(goal));
    const marker = state.continuationIntent?.marker;
    if (action !== "no timer") state.scheduleContinuationDispatch(ctx, goal.id);

    const next = structuredClone(state.settings);
    next.continuationLimits.automaticTurns = action === "pause" ? 1 : 10;
    vi.spyOn(state, "updateStatus").mockImplementationOnce(() => {
      throw new Error("status failed");
    });
    assert.throws(() => applyGoalSettings(state, next, ctx), /status failed/);
    assert.equal(state.activeGoal?.status, "active");
    assert.equal(state.continuationIntent?.marker, marker);
    if (action === "cancel" || action === "replace") state.cancelContinuationWork();
    if (action === "replace") {
      assert.ok(state.requestContinuation(state.activeGoal));
      assert.notEqual(state.continuationIntent?.marker, marker);
    }
    assert.equal(continuationMessages(mock).length, 0);
    vi.runOnlyPendingTimers();
    assert.deepEqual(
      continuationMessages(mock).map((message) => message.details.marker),
      action === "keep" || action === "pause" ? [marker] : [],
    );
  },
);

test("lowering the no-progress limit pauses and aborts in-flight Goal work", () => {
  const mock = createMockPi({ activeTools: ["goal_complete", "goal_blocked", "goal_wait"] });
  const state = new GoalRuntime(mock.pi);
  state.settings = {
    ...structuredClone(DEFAULT_GOAL_SETTINGS),
    continuationLimits: { automaticTurns: 25, noProgressTurns: 5 },
  };
  state.activeGoal = createGoal("current objective", undefined, 0);
  state.activeGoal.toolFreeRepeatCount = 3;
  state.beginAgentRun(state.activeGoal.id, "automatic");
  let aborts = 0;
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    abort: () => aborts++,
  });
  const next = {
    ...structuredClone(state.settings),
    continuationLimits: { automaticTurns: 25, noProgressTurns: 3 },
  };

  applyGoalSettings(state, next, context.ctx, { save() {} });

  assert.equal(aborts, 1);
  assert.equal(state.activeGoal?.status, "paused");
  assert.equal(state.activeGoal?.safetyPauseCause, "no_progress");
});

test("lowering a reached limit preserves an unrelated in-flight run", () => {
  const mock = createMockPi({ activeTools: ["goal_complete", "goal_blocked", "goal_wait"] });
  const state = new GoalRuntime(mock.pi);
  state.settings = {
    ...structuredClone(DEFAULT_GOAL_SETTINGS),
    continuationLimits: { automaticTurns: 25, noProgressTurns: 5 },
  };
  state.activeGoal = createGoal("current objective", undefined, 0);
  state.activeGoal.toolFreeRepeatCount = 3;
  state.beginAgentRun(null, undefined);
  let aborts = 0;
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    abort: () => aborts++,
  });
  const next = {
    ...structuredClone(state.settings),
    continuationLimits: { automaticTurns: 25, noProgressTurns: 3 },
  };

  applyGoalSettings(state, next, context.ctx, { save() {} });

  assert.equal(aborts, 0);
  assert.equal(state.agentRunGoalId, null);
  assert.equal(state.activeGoal?.status, "paused");
  assert.equal(state.activeGoal?.safetyPauseCause, "no_progress");
});

test("replacement confirmation does not replace a goal that changed while open", async () => {
  const mock = createMockPi({ activeTools: ["goal_complete", "goal_blocked", "goal_wait"] });
  const state = new GoalRuntime(mock.pi);
  state.activeGoal = createGoal("previewed objective", undefined, 0);
  const replacement = createGoal("replacement objective", undefined, 0);
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    confirm: async () => {
      state.activeGoal = replacement;
      return true;
    },
  });
  const controller = new GoalCommandController(state);

  await controller.startGoal("new objective", undefined, context.ctx);

  assert.equal(state.activeGoal?.id, replacement.id);
  assert.equal(mock.sentUserMessages.length, 0);
  assert.match(context.notifications.at(-1)?.message ?? "", /active goal changed.*try again/i);
});

test("replacement confirmation sanitizes terminal controls without changing goal data", async () => {
  const mock = createMockPi({ activeTools: ["goal_complete", "goal_blocked", "goal_wait"] });
  const state = new GoalRuntime(mock.pi);
  state.activeGoal = createGoal("current\u001b]8;;bad\u0007 objective", undefined, 0);
  let preview = "";
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    confirm: async (_title: string, message: string) => {
      preview = message;
      return false;
    },
  });
  const controller = new GoalCommandController(state);

  await controller.startGoal("new\u009b31m objective", undefined, context.ctx);

  for (const control of ["\u0007", "\u001b", "\u009b"]) {
    assert.equal(preview.includes(control), false);
  }
  assert.match(preview, /Current goal: current objective/);
  assert.doesNotMatch(preview, /]8;;bad/);
  assert.match(preview, /New goal: new 31m objective/);
  assert.equal(state.activeGoal?.text, "current\u001b]8;;bad\u0007 objective");
});

test("standard settings show all controls on one level", async () => {
  const state = runtime();
  let title = "";
  let options: string[] = [];
  const context = createMockContext({
    hasUI: true,
    mode: "tui",
    select: async (receivedTitle: string, receivedOptions: string[]) => {
      title = receivedTitle;
      options = receivedOptions;
      return undefined;
    },
  });
  await showGoalSettings(state, context.ctx, { settingsPath: "/tmp/pi-goal.json" });
  assert.match(title, /Pi Goal Settings/);
  assert.deepEqual(options, [
    "Automatic-work limit",
    "No-progress guard",
    "Retry usage limits",
    "Managed run RPC",
    "Default wait deadline",
    "Completion summary",
    "Summary template",
  ]);
});

test("Completion summary warns about cost, rolls back a failed toggle and keeps the template", async () => {
  const state = runtime();
  state.settings.completionSummary.template = "custom.md";
  const tui = createTuiHarness({ width: 80, rows: 30 });
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  const attempts: GoalSettings["completionSummary"][] = [];
  try {
    const running = showGoalSettings(state, context.ctx, {
      settingsPath: settingsPath("summary-toggle.json"),
      save(settings) {
        attempts.push(settings.completionSummary);
        if (attempts.length === 1) throw new Error("disk full");
      },
    });
    await tui.waitForOpen();
    tui.type("Completion summary");
    const frame = tui.render().join(" ").replace(/\s+/gu, " ");
    assert.match(frame, /Completion summary On/);
    assert.match(frame, /separate model run.*charges outside the Goal budget/i);
    for (const enabled of [true, false, true]) {
      tui.press("tui.select.confirm");
      await tui.waitForPending();
      await tui.waitForOpen();
      assert.deepEqual(state.settings.completionSummary, { enabled, template: "custom.md" });
      assert.match(tui.render().join(" "), enabled ? /Completion summary\s+On/ : /Completion summary\s+Off/);
    }
    assert.deepEqual(attempts, [
      { enabled: false, template: "custom.md" },
      { enabled: false, template: "custom.md" },
      { enabled: true, template: "custom.md" },
    ]);
    assert.match(context.notifications[0]?.message ?? "", /previous value remains/i);
    tui.press("ctrl+c");
    await running;
  } finally {
    tui.dispose();
  }
});

test("Summary template shows the default, edits a path and resets it without enabling summaries", async () => {
  const state = runtime();
  state.settings.completionSummary.enabled = false;
  const path = settingsPath("summary-template.json");
  const tui = createTuiHarness({ width: 80, rows: 30 });
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    custom: tui.custom,
    input: async () => "  ~/my report.md  ",
  });
  const confirm = async () => {
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
  };
  try {
    const running = showGoalSettings(state, context.ctx, { settingsPath: path });
    await tui.waitForOpen();
    tui.type("Summary template");
    assert.match(tui.render().join(" "), /Summary template\s+Default/);
    await confirm();
    assert.match(tui.render().join(" "), /Set path….*Reset to default/);
    await confirm();
    assert.deepEqual(state.settings.completionSummary, { enabled: false, template: "~/my report.md" });
    assert.deepEqual(readGoalSettings(path), { kind: "loaded", settings: state.settings });
    assert.match(tui.render().join(" "), /Summary template\s+~\/my report.md/);
    await confirm();
    tui.press("tui.select.down");
    await confirm();
    assert.deepEqual(state.settings.completionSummary, { enabled: false });
    assert.deepEqual(readGoalSettings(path), { kind: "loaded", settings: state.settings });
    assert.match(tui.render().join(" "), /Summary template\s+Default/);
    tui.press("ctrl+c");
    await running;
  } finally {
    tui.dispose();
  }
});

test.each(["cancel", "stale", "unchanged", "blank", "failure"])("Summary template input: %s", async (scenario) => {
  const state = runtime();
  state.settings.completionSummary.template = "current.md";
  const selections = ["Summary template", "Set path…", undefined, undefined];
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    select: async () => selections.shift(),
    input: async () => {
      if (scenario === "cancel") return undefined;
      if (scenario === "stale") state.closeMenuSession();
      if (scenario === "unchanged") return " current.md ";
      if (scenario === "blank") return "   ";
      return "other.md";
    },
  });
  let attempts = 0;
  await showGoalSettings(state, context.ctx, {
    settingsPath: settingsPath("summary-input.json"),
    save() {
      attempts++;
      if (scenario === "failure") throw new Error("disk full");
    },
  });
  assert.equal(attempts, scenario === "failure" || scenario === "blank" ? 1 : 0);
  assert.equal(state.settings.completionSummary.template, scenario === "blank" ? undefined : "current.md");
  if (scenario === "failure") assert.match(context.notifications.at(-1)?.message ?? "", /previous value remains/i);
});

test("Default wait deadline shows the effective value and can be changed with the keyboard", async () => {
  const state = runtime();
  const path = settingsPath("wait-deadline-keyboard.json");
  const tui = createTuiHarness({ width: 80, rows: 30 });
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    custom: tui.custom,
    input: async (title: string, placeholder: string) => {
      assert.match(title, /milliseconds.*10000 to 2147483647/i);
      assert.equal(placeholder, "300000");
      return " 600000 ";
    },
  });

  try {
    const running = showGoalSettings(state, context.ctx, { settingsPath: path });
    await tui.waitForOpen();
    tui.type("Default wait deadline");
    assert.match(tui.render().join(" "), /Default wait deadline\s+5 minutes \(300000 ms\)/i);
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join(" "), /Current: 5 minutes.*can incur model charges/i);
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(state.settings.defaultWaitDelayMs, 600_000);
    assert.match(tui.render().join(" "), /Default wait deadline\s+600000 ms/i);
    assert.deepEqual(readGoalSettings(path), {
      kind: "loaded",
      settings: state.settings,
    });
    tui.press("ctrl+c");
    await running;
  } finally {
    tui.dispose();
  }
});

test.each([
  { action: "Off", expected: null, label: "Off" },
  { action: "Reset to 5 minutes", expected: 300_000, label: "5 minutes" },
])("Default wait deadline supports $action", async ({ action, expected, label }) => {
  const state = runtime();
  state.settings.defaultWaitDelayMs = 600_000;
  const path = settingsPath(`wait-deadline-${label}.json`);
  const selections = ["Default wait deadline", action, undefined];
  const context = createMockContext({ mode: "tui", hasUI: true, select: async () => selections.shift() });
  await showGoalSettings(state, context.ctx, { settingsPath: path });

  assert.equal(state.settings.defaultWaitDelayMs, expected);
  assert.ok(context.notifications.at(-1)?.message.includes(`Default wait deadline: ${label}`));
  assert.deepEqual(readGoalSettings(path), {
    kind: "loaded",
    settings: state.settings,
  });
});

test.each([undefined, "9999", "2147483648", "10000.5", "600000"])(
  "Default wait deadline preserves the file and value after cancellation, invalid input, or failed save (%s)",
  async (value) => {
    const state = runtime();
    const path = settingsPath("wait-deadline-no-change.json");
    const original = '{"defaultWaitDelayMs":450000,"future":"keep"}\n';
    writeFileSync(path, original);
    state.settings.defaultWaitDelayMs = 450_000;
    const selections = ["Default wait deadline", "Set delay…", undefined, undefined];
    const context = createMockContext({
      mode: "tui",
      hasUI: true,
      select: async () => selections.shift(),
      input: async () => value,
    });
    let attempts = 0;
    await showGoalSettings(state, context.ctx, {
      settingsPath: path,
      save() {
        attempts++;
        throw new Error("disk full");
      },
    });

    assert.equal(state.settings.defaultWaitDelayMs, 450_000);
    assert.equal(readFileSync(path, "utf8"), original);
    assert.equal(attempts, value === "600000" ? 1 : 0);
    if (value === "600000") assert.match(context.notifications.at(-1)?.message ?? "", /previous value remains/i);
    else if (value !== undefined)
      assert.match(context.notifications.at(-1)?.message ?? "", /no settings were changed/i);
  },
);

test("/goal Settings applies the new default to the next wait without moving the existing deadline", async (t) => {
  vi.useFakeTimers();
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  const path = settingsPath("wait-deadline-next-wait.json");
  const selections = ["Settings…", "Default wait deadline", "Set delay…", undefined, "Close"];
  const { ctx, mock } = await startGoalForTest(
    { mode: "tui", hasUI: true, select: async () => selections.shift(), input: async () => "600000" },
    "finish",
    path,
  );
  const tool = requireGoalTool(mock, "goal_wait");
  const goal = requireLastGoal(mock);
  const wait = (callId: string) =>
    tool.execute(callId, { goal_id: goal.id, reason: "Waiting for review" }, undefined, undefined, ctx);

  await wait("original");
  const original = structuredClone(requireLastGoal(mock).waiting);
  assert.equal(original?.resumeAt, Date.now() + 300_000);
  await vi.advanceTimersByTimeAsync(1_000);
  await mock.commands.get("goal")?.handler("", ctx);
  assert.deepEqual(requireLastGoal(mock).waiting, original);
  const loaded = readGoalSettings(path);
  assert.equal(loaded.kind === "loaded" && loaded.settings.defaultWaitDelayMs, 600_000);
  await vi.advanceTimersByTimeAsync(298_999);
  assert.equal(continuationMessages(mock).length, 0);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(continuationMessages(mock).length, 1);
  assert.equal(mock.sentUserMessages.length, 1);

  const result = await wait("next");
  assert.equal(result.details?.resume_after_ms, 600_000);
  assert.equal(result.details?.resume_at, Date.now() + 600_000);
  await mock.events.get("session_shutdown")?.[0]?.({}, ctx);
});

test("automatic-work settings can open directly from the safety recovery flow", async () => {
  const state = runtime();
  let title = "";
  let options: string[] = [];
  const context = createMockContext({
    hasUI: true,
    mode: "tui",
    select: async (receivedTitle: string, receivedOptions: string[]) => {
      title = receivedTitle;
      options = receivedOptions;
      return undefined;
    },
  });

  await showGoalSettings(state, context.ctx, {
    settingsPath: "/tmp/pi-goal.json",
    initialScreen: "automatic",
  });

  assert.match(title, /Automatic-work limit/i);
  assert.deepEqual(options, ["Set response limit…", "Unlimited…"]);
});

test("automatic-work finite limit editor starts from the current value or built-in default", async () => {
  for (const scenario of [
    {
      initial: null,
      prefill: "25",
      entered: "25",
      expected: 25,
    },
    {
      initial: 50,
      prefill: "50",
      entered: "40",
      expected: 40,
    },
  ] as const) {
    const state = runtime();
    state.settings.continuationLimits.automaticTurns = scenario.initial;
    let saved: GoalSettings | undefined;
    let editorTitle = "";
    let editorPrefill = "";
    const selections = ["Automatic-work limit", "Set response limit…", undefined];
    const context = createMockContext({
      hasUI: true,
      mode: "tui",
      select: async () => selections.shift(),
      editor: async (title: string, prefill: string) => {
        editorTitle = title;
        editorPrefill = prefill;
        return scenario.entered;
      },
    });

    await showGoalSettings(state, context.ctx, {
      settingsPath: "/tmp/pi-goal.json",
      save(settings) {
        saved = structuredClone(settings);
      },
    });

    assert.match(editorTitle, /default: 25/i);
    assert.equal(editorPrefill, scenario.prefill);
    assert.equal(saved?.continuationLimits.automaticTurns, scenario.expected);
    assert.equal(state.settings.continuationLimits.automaticTurns, scenario.expected);
  }
});

test("a paused goal can set a limit from safety recovery, retrying invalid drafts with the original prefill", async () => {
  const state = runtime();
  state.activeGoal = {
    ...createGoal("paused", undefined, 0),
    status: "paused",
    safetyPauseCause: "continuation_limit",
  };
  const selections = ["Set response limit…"];
  const drafts = ["", "0", "2.5", "40"];
  const prefills: string[] = [];
  const save = vi.fn();
  const context = createMockContext({
    mode: "tui",
    select: async () => selections.shift(),
    editor: async (_title: string, prefill: string) => {
      prefills.push(prefill);
      return drafts.shift();
    },
  });
  await showGoalSettings(state, context.ctx, { initialScreen: "automatic", save });
  assert.deepEqual(prefills, ["25", "25", "25", "25"]);
  assert.equal(context.notifications.filter(({ level }) => level === "warning").length, 3);
  assert.equal(save.mock.calls.length, 1);
  assert.equal(state.settings.continuationLimits.automaticTurns, 40);
  assert.equal(state.activeGoal.status, "paused");
});

test.for(["editor", "confirm"] as const)("a session change during the limit %s cannot save or pause", async (step) => {
  const state = runtime();
  state.activeGoal = createGoal("original", undefined, 0);
  state.activeGoal.automaticModelTurns = 12;
  let sessionId = "old";
  const selections = ["Automatic-work limit", "Set response limit…"];
  const save = vi.fn();
  const confirm = vi.fn(async () => {
    sessionId = "new";
    return true;
  });
  const context = createMockContext({
    mode: "tui",
    sessionManager: { getSessionId: () => sessionId, getBranch: () => [] },
    select: async () => selections.shift(),
    editor: async () => {
      if (step === "editor") sessionId = "new";
      return "12";
    },
    confirm,
  });
  await showGoalSettings(state, context.ctx, { save });
  assert.equal(confirm.mock.calls.length, step === "editor" ? 0 : 1);
  assert.equal(save.mock.calls.length, 0);
  assert.equal(state.settings.continuationLimits.automaticTurns, 25);
  assert.equal(state.activeGoal.status, "active");
  assert.deepEqual(context.notifications, []);
});

test("cancelling the automatic-work finite limit editor changes nothing", async () => {
  const state = runtime();
  state.settings.continuationLimits.automaticTurns = 50;
  let saves = 0;
  const selections = ["Automatic-work limit", "Set response limit…", undefined];
  const context = createMockContext({
    hasUI: true,
    mode: "tui",
    select: async () => selections.shift(),
    editor: async () => undefined,
  });

  await showGoalSettings(state, context.ctx, {
    settingsPath: "/tmp/pi-goal.json",
    save() {
      saves++;
    },
  });

  assert.equal(saves, 0);
  assert.equal(state.settings.continuationLimits.automaticTurns, 50);
});

test("Unlimited automatic work requires a concrete confirmation and cancellation changes nothing", async () => {
  for (const confirmed of [false, true]) {
    const state = runtime();
    let confirmation = "";
    let saves = 0;
    const selections = ["Automatic-work limit", "Unlimited…", undefined];
    const context = createMockContext({
      hasUI: true,
      mode: "tui",
      select: async () => selections.shift(),
      confirm: async (_title: string, message: string) => {
        confirmation = message;
        return confirmed;
      },
    });

    await showGoalSettings(state, context.ctx, {
      settingsPath: "/tmp/pi-goal.json",
      save() {
        saves++;
      },
    });

    assert.match(confirmation, /tool loops can continue.*without a response-count limit/i);
    assert.equal(saves, confirmed ? 1 : 0);
    assert.equal(state.settings.continuationLimits.automaticTurns, confirmed ? null : 25);
  }
});

test("lowering a reached automatic-work limit previews the immediate pause", async () => {
  for (const confirmed of [false, true]) {
    const state = runtime();
    state.settings.continuationLimits.automaticTurns = 40;
    state.activeGoal = createGoal("active objective", undefined, 0);
    state.activeGoal.automaticModelTurns = 25;
    let preview = "";
    let saves = 0;
    const selections = ["Automatic-work limit", "Set response limit…", undefined];
    const context = createMockContext({
      hasUI: true,
      mode: "tui",
      select: async () => selections.shift(),
      editor: async () => "20",
      confirm: async (_title: string, message: string) => {
        preview = message;
        return confirmed;
      },
    });

    await showGoalSettings(state, context.ctx, {
      settingsPath: "/tmp/pi-goal.json",
      save() {
        saves++;
      },
    });

    assert.match(preview, /already used 25.*limit to 20.*pause.*without deleting progress/is);
    assert.equal(saves, confirmed ? 1 : 0);
    assert.equal(state.settings.continuationLimits.automaticTurns, confirmed ? 20 : 40);
    assert.equal(state.activeGoal?.status, confirmed ? "paused" : "active");
  }
});

test("automatic-work save failure preserves the previous valid setting", async () => {
  const state = runtime();
  const selections = ["Automatic-work limit", "Set response limit…", undefined];
  const context = createMockContext({
    hasUI: true,
    mode: "tui",
    select: async () => selections.shift(),
    editor: async () => "40",
  });

  await showGoalSettings(state, context.ctx, {
    settingsPath: "/tmp/pi-goal.json",
    save() {
      throw new Error("disk full");
    },
  });

  assert.equal(state.settings.continuationLimits.automaticTurns, 25);
  assert.match(context.notifications.at(-1)?.message ?? "", /previous value remains/i);
});

test("automatic-work settings stay readable and keyboard-operable at supported widths", async () => {
  const state = runtime();
  const tui = createTuiHarness({ width: 80, rows: 30 });
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });

  try {
    const running = showGoalSettings(state, context.ctx, {
      settingsPath: "/tmp/pi-goal.json",
      save() {},
    });
    await tui.waitForOpen();
    for (const width of [40, 80, 120]) {
      const lines = tui.render(width);
      assert.ok(lines.every((line) => visibleWidth(line) <= width));
      assert.match(lines.join(" "), /Automatic-work limit/i);
    }

    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    for (const width of [40, 80, 120]) {
      const lines = tui.render(width);
      const frame = lines.join(" ").replace(/\s+/gu, " ");
      assert.ok(lines.every((line) => visibleWidth(line) <= width));
      assert.match(frame, /Set response limit…/i);
      assert.match(frame, /Default: 25/i);
      assert.match(frame, /Unlimited…/i);
      assert.doesNotMatch(frame, /25 responses \(default\)/i);
    }
    tui.press("tui.select.cancel");
    await tui.waitForOpen();
    assert.match(tui.render().join(" "), /Automatic-work limit/i);
    tui.press("ctrl+c");
    await running;
  } finally {
    tui.dispose();
  }
});

test("automatic-work editing stops without side effects when its menu is disposed", async () => {
  const state = runtime();
  let saves = 0;
  const selections = ["Automatic-work limit", "Set response limit…", undefined];
  const context = createMockContext({
    hasUI: true,
    mode: "tui",
    select: async () => selections.shift(),
    editor: async () => {
      state.closeMenuSession();
      return "10";
    },
  });

  await showGoalSettings(state, context.ctx, {
    settingsPath: "/tmp/pi-goal.json",
    save() {
      saves++;
    },
  });

  assert.equal(saves, 0);
  assert.equal(state.settings.continuationLimits.automaticTurns, 25);
});

test("automatic-work editing rejects a replacement active goal without saving", async () => {
  const state = runtime();
  state.activeGoal = createGoal("original", undefined, 0);
  let saves = 0;
  const selections = ["Automatic-work limit", "Set response limit…", undefined];
  const context = createMockContext({
    hasUI: true,
    mode: "tui",
    select: async () => selections.shift(),
    editor: async () => {
      state.activeGoal = createGoal("replacement", undefined, 0);
      return "10";
    },
  });

  await showGoalSettings(state, context.ctx, {
    settingsPath: "/tmp/pi-goal.json",
    save() {
      saves++;
    },
  });

  assert.equal(saves, 0);
  assert.equal(state.settings.continuationLimits.automaticTurns, 25);
  assert.match(context.notifications.at(-1)?.message ?? "", /active goal changed/i);
});

test("Retry usage limits saves each toggle without restarting an already stopped Goal", async () => {
  const state = runtime();
  state.activeGoal = createGoal("stopped objective", undefined, 0);
  state.activeGoal.status = "usage_limited";
  const goalId = state.activeGoal.id;
  const saved: GoalSettings[] = [];
  const selections = ["Retry usage limits", "Retry usage limits", undefined];
  const context = createMockContext({
    hasUI: true,
    mode: "tui",
    select: async () => selections.shift(),
  });

  assert.equal(state.settings.retryUsageLimits, false);
  await showGoalSettings(state, context.ctx, {
    settingsPath: "/tmp/pi-goal.json",
    save(settings) {
      saved.push(structuredClone(settings));
    },
  });

  assert.deepEqual(
    saved.map((settings) => settings.retryUsageLimits),
    [true, false],
  );
  assert.deepEqual(state.settings, DEFAULT_GOAL_SETTINGS);
  assert.equal(state.activeGoal?.id, goalId);
  assert.equal(state.activeGoal?.status, "usage_limited");
  assert.match(context.notifications.at(-1)?.message ?? "", /Retry usage limits: Off/i);
});

test("Retry usage limits rolls back after save or application failure in both directions", async () => {
  for (const initial of [false, true]) {
    for (const failure of ["save", "apply"] as const) {
      const state = runtime();
      state.settings.retryUsageLimits = initial;
      if (failure === "apply") {
        state.enforceAutomaticTurnLimit = () => {
          throw new Error("application failed");
        };
      }
      const saved: boolean[] = [];
      const selections = ["Retry usage limits", undefined];
      const context = createMockContext({
        hasUI: true,
        mode: "tui",
        select: async () => selections.shift(),
      });

      await showGoalSettings(state, context.ctx, {
        settingsPath: "/tmp/pi-goal.json",
        save(settings) {
          if (failure === "save") throw new Error("disk full");
          saved.push(settings.retryUsageLimits);
        },
      });

      assert.equal(state.settings.retryUsageLimits, initial);
      assert.deepEqual(saved, failure === "save" ? [] : [!initial, initial]);
      assert.match(context.notifications.at(-1)?.message ?? "", /previous value remains/i);
    }
  }
});

test("Retry usage limits retains Kit framing, warnings, and remapped standard actions", async () => {
  const state = runtime();
  const roles: Array<{ role: string; text: string }> = [];
  const tui = createTuiHarness({
    width: 80,
    rows: 30,
    theme: {
      fg: (role, text) => {
        roles.push({ role, text });
        return text;
      },
      bold: (text) => text,
    },
    keybindings: new KeybindingsManager(TUI_KEYBINDINGS, {
      "tui.select.down": "ctrl+n",
      "tui.select.up": "ctrl+p",
      "tui.select.confirm": "ctrl+y",
      "tui.select.cancel": "ctrl+q",
    }),
  });
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  const saved: boolean[] = [];

  try {
    const running = showGoalSettings(state, context.ctx, {
      settingsPath: "/tmp/pi-goal.json",
      save(settings) {
        saved.push(settings.retryUsageLimits);
      },
    });
    await tui.waitForOpen();
    tui.send("\u000e");
    tui.send("\u000e");
    for (const width of [40, 80, 120]) {
      const lines = tui.render(width);
      const frame = lines.join(" ").replace(/\s+/gu, " ");
      assert.ok(lines.every((line) => visibleWidth(line) <= width));
      assert.equal(lines[0], "─".repeat(width));
      assert.equal(lines.at(-1), "─".repeat(width));
      assert.match(frame, /→ Retry usage limits\s+Off/);
      assert.match(frame, /repeated provider requests.*charges/i);
      assert.match(frame, /billing.*indefinitely/i);
      assert.match(frame, /15-minute fallback/i);
      assert.match(frame, /Ctrl\+Y.*change/i);
      assert.match(frame, /Ctrl\+Q.*back/i);
    }
    assert.ok(roles.some(({ role, text }) => role === "border" && text === "─".repeat(80)));
    assert.ok(roles.some(({ role, text }) => role === "muted" && /provider requests/i.test(text)));

    tui.send("\u0019");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(state.settings.retryUsageLimits, true);
    assert.match(tui.render().join(" "), /Retry usage limits\s+On/);
    assert.deepEqual(saved, [true]);
    tui.send(" ");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(state.settings.retryUsageLimits, false);
    assert.deepEqual(saved, [true, false]);

    for (const rows of [8, 7, 4, 30]) {
      const lines = tui.resize({ width: 40, rows });
      assert.ok(lines.length <= Math.max(1, rows - 3));
      assert.ok(lines.every((line) => visibleWidth(line) <= 40));
      assert.match(lines.join(" "), /→ Retry usage limits/);
      assert.equal(lines[0] === "─".repeat(40), rows >= 8);
    }
    for (const width of [1, 20, 80]) {
      const lines = tui.render(width);
      assert.ok(lines.every((line) => visibleWidth(line) <= width));
    }
    tui.invalidate();
    assert.match(tui.render().join(" "), /Retry usage limits/);
    tui.send("\u0011");
    await running;
    assert.equal(tui.isOpen, false);
  } finally {
    tui.dispose();
  }
});

test("Retry usage limits reverts its displayed value after failure and the next toggle can save", async () => {
  const state = runtime();
  const tui = createTuiHarness({ width: 80, rows: 30 });
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  let attempts = 0;
  try {
    const running = showGoalSettings(state, context.ctx, {
      settingsPath: "/tmp/pi-goal.json",
      save() {
        attempts++;
        if (attempts === 1) throw new Error("disk full");
      },
    });
    await tui.waitForOpen();
    tui.type("Retry usage");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(state.settings.retryUsageLimits, false);
    assert.match(tui.render().join(" "), /Retry usage limits\s+Off/);
    assert.match(context.notifications.at(-1)?.message ?? "", /previous value remains/i);
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(state.settings.retryUsageLimits, true);
    assert.match(tui.render().join(" "), /Retry usage limits\s+On/);
    assert.equal(attempts, 2);
    tui.press("ctrl+c");
    await running;
  } finally {
    tui.dispose();
  }
});

test("Managed run RPC setting defaults off and saves immediately", async () => {
  const state = runtime();
  let saved: GoalSettings | undefined;
  const selections = ["Managed run RPC", undefined];
  const context = createMockContext({
    hasUI: true,
    mode: "tui",
    select: async () => selections.shift(),
  });

  assert.equal(state.settings.rpc.enabled, false);
  await showGoalSettings(state, context.ctx, {
    settingsPath: "/tmp/pi-goal.json",
    save(settings) {
      saved = structuredClone(settings);
    },
  });

  assert.equal(saved?.rpc.enabled, true);
  assert.equal(state.settings.rpc.enabled, true);
  assert.match(context.notifications.at(-1)?.message ?? "", /Managed run RPC: On/i);
});

test("Managed run RPC setting disables immediately", async () => {
  const state = runtime();
  state.settings = {
    ...structuredClone(state.settings),
    rpc: { enabled: true },
  };
  let saved: GoalSettings | undefined;
  const selections = ["Managed run RPC", undefined];
  const context = createMockContext({
    hasUI: true,
    mode: "tui",
    select: async () => selections.shift(),
  });

  await showGoalSettings(state, context.ctx, {
    settingsPath: "/tmp/pi-goal.json",
    save(settings) {
      saved = structuredClone(settings);
    },
  });

  assert.equal(saved?.rpc.enabled, false);
  assert.equal(state.settings.rpc.enabled, false);
  assert.match(context.notifications.at(-1)?.message ?? "", /Managed run RPC: Off/i);
});

test("Managed run RPC setting rolls back when save fails", async () => {
  const state = runtime();
  const selections = ["Managed run RPC", undefined];
  const context = createMockContext({
    hasUI: true,
    mode: "tui",
    select: async () => selections.shift(),
  });

  await showGoalSettings(state, context.ctx, {
    settingsPath: "/tmp/pi-goal.json",
    save() {
      throw new Error("disk full");
    },
  });

  assert.equal(state.settings.rpc.enabled, false);
  assert.match(context.notifications.at(-1)?.message ?? "", /previous value remains/i);
});

test("settings and invalid-file details render no cells at zero width", async () => {
  for (const invalid of [false, true]) {
    const state = runtime();
    if (invalid) state.settingsLoadIssue = { kind: "invalid", reason: "invalid settings shape" };
    const frames: string[][] = [];
    const context = createMockContext({
      mode: "tui",
      hasUI: true,
      custom: async (factory: unknown) => {
        const harness = createCustomSelectorHarness(factory);
        try {
          frames.push(harness.render(0));
          harness.invalidate();
          frames.push(harness.render(0));
          harness.handleInput("\u0003");
          return await harness.resultPromise;
        } finally {
          harness.dispose();
        }
      },
    });

    await showGoalSettings(state, context.ctx, { settingsPath: "/tmp/pi-goal.json" });

    assert.deepEqual(frames, [[], []]);
    assert.deepEqual(state.settings, DEFAULT_GOAL_SETTINGS);
  }
});

test("invalid settings use a standard read-only detail screen", async () => {
  const state = runtime();
  state.settingsLoadIssue = { kind: "invalid", reason: "invalid settings shape" };
  let title = "";
  let saves = 0;
  const context = createMockContext({
    hasUI: true,
    mode: "tui",
    select: async (receivedTitle: string) => {
      title = receivedTitle;
      return undefined;
    },
  });
  await showGoalSettings(state, context.ctx, {
    settingsPath: "/tmp/pi-goal.json",
    save() {
      saves++;
    },
  });
  assert.equal(saves, 0);
  assert.match(title, /Retry usage limits: Off/i);
  assert.match(title, /Read only/i);
  assert.match(title, /Invalid settings file/i);
  assert.match(title, /Automatic-work limit: Up to 25 responses/i);
  assert.match(title, /Managed run RPC: Off/i);
  assert.match(title, /Completion summary: On/i);
  assert.match(title, /Summary template: Default/i);
});

test("showGoalSettings never opens or saves settings outside TUI and gives RPC a manual path", async () => {
  for (const mode of ["rpc", "print", "json"] as const) {
    const state = runtime();
    let customCalls = 0;
    let saves = 0;
    const context = createMockContext({
      mode,
      hasUI: mode === "rpc",
      custom: async () => {
        customCalls++;
      },
    });
    await showGoalSettings(state, context.ctx, {
      settingsPath: "/tmp/pi-goal.json",
      save() {
        saves++;
      },
    });
    assert.equal(customCalls, 0);
    assert.equal(saves, 0);
    assert.deepEqual(state.settings, DEFAULT_GOAL_SETTINGS);
    if (mode === "rpc") {
      assert.match(context.notifications.at(-1)?.message ?? "", /Edit pi-goal settings manually: \/tmp\/pi-goal.json/);
    }
  }
});
