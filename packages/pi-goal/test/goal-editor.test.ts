import assert from "node:assert/strict";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { registerGoalCommand } from "../src/command-registration.js";
import { GoalCommandController } from "../src/commands.js";
import { createGoal, GoalRuntime } from "../src/runtime.js";
import { DEFAULT_GOAL_SETTINGS } from "../src/settings.js";

function openGoal(objective?: string) {
  const mock = createMockPi({ activeTools: ["goal_complete", "goal_blocked", "goal_wait"] });
  const runtime = new GoalRuntime(mock.pi);
  runtime.settings = structuredClone(DEFAULT_GOAL_SETTINGS);
  if (objective) runtime.activeGoal = createGoal(objective, undefined, 0);
  const externalEditor = `"${process.execPath}" -e "require('node:fs').appendFileSync(process.argv[1], '4')"`;
  Object.assign(mock.rawPi, { getSettings: () => ({ externalEditor }) });
  const keybindings = new KeybindingsManager({
    ...TUI_KEYBINDINGS,
    "app.editor.external": { defaultKeys: "ctrl+g", description: "Open external editor" },
  });
  const tui = createTuiHarness({ keybindings });
  const custom: ExtensionContext["ui"]["custom"] = (factory, options) =>
    tui.custom((host, ...args) => factory(Object.assign(host, { stop() {}, start() {} }), ...args), options);
  const editor = vi.fn(async () => undefined);
  const confirm = vi.fn(async () => true);
  const { ctx, notifications } = createMockContext({ mode: "tui", custom, editor, confirm });
  registerGoalCommand(mock.pi, runtime, new GoalCommandController(runtime), {
    settingsPath: `${process.env.PI_CODING_AGENT_DIR}/goal-editor-test.json`,
  });
  const command = mock.commands.get("goal");
  assert.ok(command);
  const running = Promise.resolve(command.handler("", ctx));
  async function screen(title: RegExp) {
    await Promise.race([tui.waitForOpen(), running]);
    assert.equal(editor.mock.calls.length, 0, "must not use ctx.ui.editor");
    assert.ok(tui.isOpen, JSON.stringify(notifications));
    assert.match(tui.render().join(" "), title);
  }
  function choose(index = 0) {
    for (let i = 0; i < index; i++) tui.press("tui.select.down");
    tui.press("tui.select.confirm");
  }
  async function openLimit() {
    choose(2);
    await screen(/Pi Goal Settings/);
    choose();
    await tui.waitForPending();
    await screen(/Set response limit/);
    choose();
    await screen(/Automatic-work response limit/);
  }
  return { tui, runtime, mock, confirm, running, screen, choose, openLimit, notifications };
}

test.for(["objective", "limit"])("/goal uses the effective external editor for the %s draft only", async (route, t) => {
  vi.stubEnv("VISUAL", "missing-test-editor");
  t.onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { tui, runtime, mock, running, screen, choose, openLimit } = openGoal();
  t.onTestFinished(tui.dispose);
  await screen(/Start a goal/);
  if (route === "limit") {
    await openLimit();
  } else {
    choose();
    await screen(/Goal objective/);
    tui.type("first line");
    tui.send("\n");
    tui.type("step ");
  }
  assert.match(tui.render().join(" "), /external editor/);
  tui.send("\x07");
  await tui.waitForPending();
  assert.match(tui.render().join(" "), route === "limit" ? /254/ : /step 4/);
  assert.equal(runtime.settings.continuationLimits.automaticTurns, 25);
  assert.equal(runtime.activeGoal?.text, undefined);
  assert.equal(mock.sentUserMessages.length, 0);
  tui.press("tui.input.submit");
  if (route === "limit") {
    await screen(/254 responses/);
    tui.press("ctrl+c");
    await tui.waitForPending();
    await screen(/Start a goal/);
    tui.press("ctrl+c");
  }
  await running;
  if (route === "limit") {
    assert.equal(runtime.settings.continuationLimits.automaticTurns, 254);
    assert.equal(mock.sentUserMessages.length, 0);
  } else {
    assert.equal(runtime.activeGoal?.text, "first line\nstep 4");
    assert.equal(mock.sentUserMessages.length, 1);
  }
});

test("disposing the response-limit editor retires the settings and Goal menus without saving", async (t) => {
  const { tui, runtime, running, screen, openLimit, notifications } = openGoal();
  t.onTestFinished(tui.dispose);
  await screen(/Start a goal/);
  await openLimit();
  tui.type("4");
  tui.dispose();
  await Promise.race([running, tui.waitForOpen()]);
  assert.equal(tui.isOpen, false);
  assert.equal(runtime.settings.continuationLimits.automaticTurns, 25);
  assert.deepEqual(notifications, []);
});

test.for(["preset", "custom"])(
  "%s budget releases the previous dialog and returns to the chooser on cancel",
  async (route, t) => {
    const { tui, mock, running, screen, choose } = openGoal();
    t.onTestFinished(tui.dispose);
    await screen(/Start a goal/);
    choose(1);
    await screen(/Choose token budget/);
    if (route === "custom") {
      choose(3);
      await screen(/Custom token budget/);
      tui.type("72k");
      tui.press("tui.input.submit");
      await tui.waitForPending();
    } else choose();
    await screen(route === "custom" ? /Goal objective · Token budget 72k/ : /Goal objective · Token budget 25k/);
    tui.type("unsent");
    tui.press(route === "custom" ? "ctrl+c" : "tui.select.cancel");
    await screen(/Choose token budget/);
    tui.press("ctrl+c");
    await running;
    assert.equal(mock.sentUserMessages.length, 0);
  },
);

test.for(["dispose", "session", "replacement"])("an active edit becomes stale on %s", async (reason, t) => {
  const { tui, runtime, mock, running, screen, choose, confirm } = openGoal("original");
  t.onTestFinished(tui.dispose);
  await screen(/Edit goal/);
  choose(1);
  await screen(/Edit goal objective/);
  assert.match(tui.render().join(" "), /original/);
  tui.type(" changed");
  if (reason === "dispose") tui.dispose();
  else if (reason === "session") runtime.replaceMenuSession();
  else {
    runtime.activeGoal = createGoal("replacement", undefined, 0);
    tui.press("tui.input.submit");
  }
  await running;
  assert.equal(tui.isOpen, false);
  assert.equal(tui.openCount, 2);
  assert.equal(confirm.mock.calls.length, 0);
  assert.equal(runtime.activeGoal?.text, reason === "replacement" ? "replacement" : "original");
  assert.equal(mock.sentUserMessages.length, 0);
});
