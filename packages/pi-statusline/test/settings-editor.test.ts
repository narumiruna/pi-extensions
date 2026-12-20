import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { afterEach, beforeEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { registerStatuslineCommand, type StatuslineCommandOptions } from "../src/commands.js";
import {
  DEFAULT_STATUSLINE_DOCUMENT,
  loadStatuslineSettings,
  saveStatuslineSettingsDocument,
  settingsFilePath,
} from "../src/settings.js";
import statusline from "../src/statusline.js";

const original = '{"palettePreset":"sunset"}';
const edited = '{\n  "palettePreset": "ocean",\n  "future": true\n}';
let root: string;
let path: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "statusline-editor-"));
  path = settingsFilePath(root);
  vi.stubEnv("PI_CODING_AGENT_DIR", root);
  vi.stubEnv("VISUAL", join(root, "missing-visual"));
  vi.stubEnv("EDITOR", join(root, "missing-editor"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const mock = createMockPi();
  const keybindings = new KeybindingsManager({ ...TUI_KEYBINDINGS, "app.editor.external": { defaultKeys: "ctrl+g" } });
  const tui = createTuiHarness({ keybindings });
  const start = vi.fn();
  const stop = vi.fn();
  const custom: typeof tui.custom = (factory, options) =>
    tui.custom((host, ...args) => factory(Object.assign(host, { start, stop }), ...args), options);
  const nativeEditor = vi.fn(async () => undefined);
  const { ctx, notifications } = createMockContext({ mode: "tui", cwd: root, custom, editor: nativeEditor });

  async function open(route: "settings" | "advanced") {
    const command = mock.commands.get("statusline");
    assert.ok(command);
    const running = Promise.resolve(command.handler(route === "settings" ? "settings" : "", ctx));
    const waitForScreen = async () => {
      await Promise.race([tui.waitForOpen(), running]);
      assert.equal(nativeEditor.mock.calls.length, 0, "must open the Kit dialog instead of ctx.ui.editor");
      assert.ok(tui.isOpen);
    };
    await waitForScreen();
    if (route === "advanced") {
      tui.press("tui.select.down");
      tui.press("tui.select.down");
      tui.press("tui.select.confirm");
      await waitForScreen();
      assert.match(tui.render().join("\n"), /Edit settings JSON/u);
      tui.press("tui.select.down");
      tui.press("tui.select.confirm");
      await waitForScreen();
    }
    assert.equal(tui.openCount, route === "settings" ? 1 : 3);
    assert.match(tui.render().join("\n"), /pi-statusline\.json — save and close to apply/u);
    return { running };
  }

  async function emit(event: string, reason?: string, owner = ctx) {
    for (const handler of mock.events.get(event) ?? []) await handler({ reason }, owner);
  }

  return { mock, tui, start, stop, open, emit, nativeEditor, ctx, notifications };
}

test.each(["settings", "advanced"] as const)("%s: Ctrl+G edits the draft without saving", async (route) => {
  const f = fixture();
  if (route === "settings") writeFileSync(path, original);
  const script = join(root, "edit.cjs");
  const received = join(root, "received");
  writeFileSync(
    script,
    `const fs = require("node:fs");
     fs.copyFileSync(process.argv[2], ${JSON.stringify(received)});
     fs.writeFileSync(process.argv[2], ${JSON.stringify(edited)});`,
  );
  Object.assign(f.mock.rawPi, { getSettings: () => ({ externalEditor: `"${process.execPath}" "${script}"` }) });
  statusline(f.mock.pi);
  await f.emit("session_start");
  try {
    const { running } = await f.open(route);
    f.tui.send("\x07");
    await f.tui.waitForPending();
    assert.equal(f.stop.mock.calls.length, 1);
    assert.equal(f.start.mock.calls.length, 1);
    assert.match(f.tui.render().join("\n"), /ocean/u);
    if (route === "settings") {
      assert.equal(readFileSync(received, "utf8"), original);
      assert.equal(readFileSync(path, "utf8"), original);
    } else {
      assert.deepEqual(JSON.parse(readFileSync(received, "utf8")), JSON.parse(DEFAULT_STATUSLINE_DOCUMENT));
      assert.equal(existsSync(path), false);
    }
    assert.deepEqual(f.notifications, []);
    f.tui.press(route === "settings" ? "tui.input.submit" : "tui.select.cancel");
    await running;
    assert.equal(f.tui.isOpen, false);
    if (route === "settings") {
      assert.equal(readFileSync(path, "utf8"), edited);
      assert.deepEqual(f.notifications, [
        { level: "info", message: "pi-statusline settings saved and applied (1 warning)." },
      ]);
    } else {
      assert.equal(existsSync(path), false);
      assert.deepEqual(f.notifications, []);
    }
  } finally {
    await f.emit("session_shutdown");
  }
});

test.each(["reload", "replacement", "unrelated quit during reload"])(
  "only quit from the same session waits for the outgoing editor: %s",
  async (end) => {
    const f = fixture();
    Object.assign(f.mock.rawPi, { getSettings: () => ({}) });
    statusline(f.mock.pi);
    await f.emit("session_start");
    const { running } = await f.open("settings");
    const gate = Promise.withResolvers<void>();
    const create = vi.spyOn(fs, "mkdtemp").mockImplementationOnce(async () => {
      await gate.promise;
      throw new Error("editor canceled");
    });
    f.tui.send("\x07");
    create.mockRestore();
    assert.equal(f.stop.mock.calls.length, 1);
    const unrelated = end === "unrelated quit during reload";
    const first = end === "replacement" ? f.emit("session_start") : f.emit("session_shutdown", "reload");
    const quit = f.emit("session_shutdown", "quit", unrelated ? createMockContext().ctx : undefined);
    const early = await Promise.race([quit.then(() => true), new Promise((resolve) => setImmediate(resolve, false))]);
    gate.resolve();
    await Promise.all([first, quit, running]);
    assert.equal(f.start.mock.calls.length, unrelated ? 1 : 0);
    assert.equal(early, unrelated);
    assert.equal(existsSync(path), false);
  },
);

test("a session tree change during the lazy command import retires the original settings request", async () => {
  const f = fixture();
  Object.assign(f.mock.rawPi, { getSettings: () => ({}) });
  statusline(f.mock.pi);
  await f.emit("session_start");
  try {
    const running = f.mock.commands.get("statusline")?.handler("settings", f.ctx);
    await f.emit("session_tree");
    await Promise.race([running, f.tui.waitForOpen()]);
    assert.equal(f.nativeEditor.mock.calls.length, 0);
    assert.equal(f.tui.openCount, 0);
    assert.equal(existsSync(path), false);
    assert.deepEqual(f.notifications, []);
  } finally {
    await f.emit("session_shutdown");
  }
});

function commandFixture() {
  writeFileSync(path, original);
  const f = fixture();
  const owner = new AbortController();
  const isCurrent = vi.fn(() => true);
  const getMenuOwner = vi.fn(() => ({ signal: owner.signal, isCurrent }));
  const save = vi.fn(saveStatuslineSettingsDocument);
  const apply = vi.fn<StatuslineCommandOptions["apply"]>();
  registerStatuslineCommand(f.mock.pi, {
    settingsPath: path,
    getLoaded: () => loadStatuslineSettings(path),
    getMenuOwner,
    save,
    apply,
  });
  function replace(text: string) {
    f.tui.send("\x15");
    f.tui.send(`\x1b[200~${text}\x1b[201~`);
  }
  return { ...f, save, apply, getMenuOwner, owner, isCurrent, replace };
}

test.each(["escape", "ctrl+c", "dispose", "abort", "stale"])("%s skips saving and applying JSON", async (reason) => {
  const f = commandFixture();
  const { running } = await f.open(reason === "abort" ? "advanced" : "settings");
  f.replace(edited);
  if (reason === "abort") f.owner.abort();
  else if (reason === "stale") {
    f.isCurrent.mockReturnValue(false);
    f.tui.press("tui.input.submit");
  } else if (reason === "dispose") f.tui.dispose();
  else f.tui.press(reason === "escape" ? "tui.select.cancel" : "ctrl+c");
  await running;
  assert.equal(f.getMenuOwner.mock.calls.length, 1);
  assert.equal(f.save.mock.calls.length, 0);
  assert.equal(f.apply.mock.calls.length, 0);
  assert.equal(readFileSync(path, "utf8"), original);
  assert.deepEqual(f.notifications, []);
});

test("Advanced submission saves and applies once and reports the warning count", async () => {
  const f = commandFixture();
  const { running } = await f.open("advanced");
  const text = '{"segments":["model"],"future":true,"other":2}';
  f.replace(text);
  f.tui.press("tui.input.submit");
  await running;
  assert.deepEqual(f.save.mock.calls, [[path, text]]);
  assert.equal(f.apply.mock.calls.length, 1);
  assert.deepEqual(f.apply.mock.calls[0][0].config.segments, ["model"]);
  assert.deepEqual(f.notifications, [
    { level: "info", message: "pi-statusline settings saved and applied (2 warnings)." },
  ]);
});

test("submitting empty JSON reports one validation error without changing the footer", async () => {
  const f = commandFixture();
  const { running } = await f.open("settings");
  f.tui.send("\x15");
  f.tui.press("tui.input.submit");
  await running;
  assert.deepEqual(f.save.mock.calls, [[path, ""]]);
  assert.equal(f.apply.mock.calls.length, 0);
  assert.equal(readFileSync(path, "utf8"), original);
  assert.equal(f.notifications.length, 1);
  assert.equal(f.notifications[0].level, "error");
  assert.match(f.notifications[0].message, /not saved: Unable to parse JSON/u);
});

test.each([false, true])("failed apply restores settings unless a newer file exists: %s", async (replaced) => {
  const f = commandFixture();
  const newer = '{"segments":["time"]}';
  f.apply.mockImplementationOnce(() => {
    if (replaced) writeFileSync(path, newer);
    throw new Error("footer rejected settings");
  });
  const { running } = await f.open("settings");
  f.replace(edited);
  f.tui.press("tui.input.submit");
  await running;
  assert.equal(readFileSync(path, "utf8"), replaced ? newer : original);
  assert.deepEqual(
    f.apply.mock.calls.map(([settings]) => settings.rawDocument),
    replaced ? [edited] : [edited, original],
  );
  assert.equal(f.notifications.length, 1);
  assert.equal(f.notifications[0].level, "error");
  assert.match(f.notifications[0].message, /footer rejected settings/u);
  assert.match(
    f.notifications[0].message,
    replaced ? /rollback failed.*newer file was preserved/u : /previous settings restored/u,
  );
});
