import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { type TestContext, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import piStarship from "../src/pi-starship.js";
import { createProfile, listHistory, readProfile } from "../src/profile-store.js";

const active = "format = 'active'\n";

async function start(t: TestContext, args: string) {
  const root = mkdtempSync(join(tmpdir(), "starship-editor-"));
  const path = join(root, "pi-starship.toml");
  const script = join(root, "edit.cjs");
  vi.stubEnv("PI_CODING_AGENT_DIR", root);
  vi.stubEnv("VISUAL", join(root, "unused-editor"));
  t.onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(path, active);
  const mock = createMockPi();
  Object.assign(mock.rawPi, { getSettings: () => ({ externalEditor: `"${process.execPath}" "${script}"` }) });
  piStarship(mock.pi);
  const keybindings = new KeybindingsManager({ ...TUI_KEYBINDINGS, "app.editor.external": { defaultKeys: "ctrl+g" } });
  const tui = createTuiHarness({ rows: 36, keybindings });
  const restart = vi.fn();
  const custom: ExtensionUIContext["custom"] = (factory, options) =>
    tui.custom((host, ...rest) => factory(Object.assign(host, { start: restart, stop() {} }), ...rest), options);
  const editor = vi.fn(async () => undefined);
  const confirm = vi.fn(async () => true);
  const context = createMockContext({ mode: "tui", cwd: root, custom, editor, confirm });
  const emit = async (name: string, reason?: string, ctx = context.ctx) => {
    for (const handler of mock.events.get(name) ?? []) await handler({ reason }, ctx);
  };
  await emit("session_start");
  const command = mock.commands.get("starship");
  assert.ok(command);
  const running = Promise.resolve(command.handler(args, context.ctx));
  t.onTestFinished(async () => {
    await emit("session_shutdown");
    tui.dispose();
    await running;
  });
  async function screen(title: RegExp) {
    await Promise.race([tui.waitForOpen(), running]);
    assert.equal(editor.mock.calls.length, 0, "must use Kit instead of ctx.ui.editor");
    const frame = tui.render().join("\n");
    assert.match(frame, title);
    return frame;
  }
  return { tui, path, script, confirm, emit, restart, screen, running, notifications: context.notifications };
}

test("settings uses Pi's external editor command and waits for submit, preview and confirmation", async (t) => {
  const { tui, path, script, confirm, screen, running } = await start(t, "settings");
  const draft = "# edited externally\nformat = 'updated'";
  writeFileSync(
    script,
    `const fs = require('node:fs'); const path = process.argv[2];
if (fs.readFileSync(path, 'utf8') !== ${JSON.stringify(active)}) process.exit(1);
fs.writeFileSync(path, ${JSON.stringify(draft)});`,
  );
  assert.match(await screen(/Customize footer/u), /format = 'active'/u);
  tui.send("\x07");
  await tui.waitForPending();
  assert.match(await screen(/Customize footer/u), /edited externally/u);
  assert.equal(tui.openCount, 1);
  tui.press("tui.input.submit");
  assert.match(await screen(/Footer preview/u), /updated/u);
  assert.equal(readFileSync(path, "utf8"), active);
  assert.equal(confirm.mock.calls.length, 0);
  tui.press("tui.select.confirm");
  await running;
  assert.equal(confirm.mock.calls.length, 1);
  assert.equal(readFileSync(path, "utf8"), draft);
});

test("invalid footer TOML is prefilled on retry and Escape discards it", async (t) => {
  const { tui, path, confirm, screen, running } = await start(t, "settings");
  await screen(/Customize footer/u);
  tui.type("[invalid");
  tui.press("tui.input.submit");
  await screen(/Configuration needs attention/u);
  tui.press("tui.select.confirm");
  assert.match(await screen(/Customize footer/u), /\[invalid/u);
  tui.press("tui.select.cancel");
  await running;
  assert.equal(confirm.mock.calls.length, 0);
  assert.equal(readFileSync(path, "utf8"), active);
});

test.for(["tree", "reload", "quit"])(
  "%s during an external footer edit restores only a live terminal",
  async (reason, t) => {
    const { tui, path, script, confirm, emit, restart, screen, running } = await start(t, "settings");
    await screen(/Customize footer/u);
    writeFileSync(script, "process.exit(1)");
    tui.send("\x07");
    assert.equal(restart.mock.calls.length, 0);
    if (reason === "tree") await emit("session_tree");
    else {
      await emit("session_shutdown", reason);
      assert.equal(restart.mock.calls.length, reason === "quit" ? 0 : 1);
    }
    await running;
    assert.equal(restart.mock.calls.length, reason === "quit" ? 0 : 1);
    assert.equal(tui.openCount, 1);
    assert.equal(confirm.mock.calls.length, 0);
    assert.equal(readFileSync(path, "utf8"), active);
  },
);

test.for(["same", "unrelated"])(
  "quit from the %s session during an external footer edit and reload",
  async (session, t) => {
    const { tui, emit, restart, screen, running } = await start(t, "settings");
    await screen(/Customize footer/u);
    const gate = Promise.withResolvers<void>();
    const create = vi.spyOn(fs, "mkdtemp").mockImplementationOnce(async () => {
      await gate.promise;
      throw new Error("editor canceled");
    });
    tui.send("\x07");
    create.mockRestore();
    const reload = emit("session_shutdown", "reload");
    const quit = emit("session_shutdown", "quit", session === "same" ? undefined : createMockContext().ctx);
    const early = await Promise.race([quit.then(() => true), new Promise((resolve) => setImmediate(resolve, false))]);
    gate.resolve();
    await Promise.all([quit, reload, running]);
    assert.equal(restart.mock.calls.length, session === "same" ? 0 : 1);
    assert.equal(early, session !== "same");
  },
);

test("a footer draft cannot overwrite a file changed while editing", async (t) => {
  const { tui, path, screen, running, notifications } = await start(t, "settings");
  await screen(/Customize footer/u);
  tui.type("# my draft");
  const replacement = "format = 'newer'\n";
  writeFileSync(path, replacement);
  tui.press("tui.input.submit");
  await screen(/Footer preview/u);
  tui.press("tui.select.confirm");
  await screen(/Footer preview/u);
  assert.equal(notifications.at(-1)?.level, "error");
  tui.press("tui.select.cancel");
  await running;
  assert.equal(readFileSync(path, "utf8"), replacement);
  assert.deepEqual(listHistory(path), []);
});

test("session replacement dismisses a footer draft without previewing or writing it", async (t) => {
  const { tui, path, confirm, emit, screen, running, notifications } = await start(t, "settings");
  await screen(/Customize footer/u);
  tui.type("# stale");
  await emit("session_start");
  assert.equal(tui.isOpen, false);
  await running;
  assert.equal(tui.openCount, 1);
  assert.equal(confirm.mock.calls.length, 0);
  assert.deepEqual(notifications, []);
  assert.equal(readFileSync(path, "utf8"), active);
  assert.deepEqual(listHistory(path), []);
});

test("preset customization keeps the draft after validation failure and preview, then backs out", async (t) => {
  const { tui, path, confirm, screen, running } = await start(t, "");
  await screen(/pi-starship/u);
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  await screen(/Presets/u);
  tui.send("e");
  assert.match(await screen(/Customize Minimal preset/u), /bold yellow/u);
  tui.type("[time");
  tui.press("tui.input.submit");
  await screen(/Preset needs attention/u);
  tui.press("tui.select.confirm");
  assert.match(await screen(/Customize Minimal preset/u), /\[time/u);
  tui.type("]");
  tui.press("tui.input.submit");
  await screen(/Minimal preset preview/u);
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  assert.match(await screen(/Customize Minimal preset/u), /\[time\]/u);
  tui.press("tui.select.cancel");
  await screen(/→ Presets/u);
  tui.press("ctrl+c");
  await running;
  assert.equal(confirm.mock.calls.length, 0);
  assert.equal(readFileSync(path, "utf8"), active);
});

for (const exit of ["dispose", "ctrl+c"] as const) {
  test(`${exit} in a reopened profile draft closes the workflow without saving`, async (t) => {
    const { tui, path, confirm, screen, running, notifications } = await start(t, "");
    const original = createProfile(path, "Blue", "format = 'profile'\n");
    await screen(/pi-starship/u);
    for (const [moves, title] of [
      [2, /Profiles/u],
      [1, /Profile: Blue/u],
      [2, /Edit profile: Blue/u],
    ] as const) {
      for (let i = 0; i < moves; i++) tui.press("tui.select.down");
      tui.press("tui.select.confirm");
      await screen(title);
    }
    assert.match(tui.render().join("\n"), /format = 'profile'/u);
    tui.type("# draft");
    tui.press("tui.input.submit");
    await screen(/Profile draft preview/u);
    tui.press("tui.select.cancel");
    assert.match(await screen(/Edit profile: Blue/u), /# draft/u);
    const replacement = "format = 'replaced'\n";
    if (exit === "dispose") {
      writeFileSync(original.path, replacement);
      tui.dispose();
    } else tui.press("ctrl+c");
    await Promise.race([running, tui.waitForOpen()]);
    assert.equal(tui.isOpen, false);
    await running;
    assert.deepEqual(notifications, []);
    assert.equal(confirm.mock.calls.length, 0);
    assert.equal(readProfile(path, "Blue").rawDocument, exit === "dispose" ? replacement : original.rawDocument);
    assert.equal(readFileSync(path, "utf8"), active);
  });
}
