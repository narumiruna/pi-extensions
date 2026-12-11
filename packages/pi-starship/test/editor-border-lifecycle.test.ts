import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CustomEditor, type ExtensionCommandContext, initTheme, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  CURSOR_MARKER,
  type EditorTheme,
  getKeybindings,
  stripTerminalSequences,
  type TUI,
} from "@earendil-works/pi-tui";
import { createTuiHarness, FullscreenTerminal } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import piStarship from "../src/pi-starship.js";
import { createProfile, listHistory } from "../src/profile-store.js";

const footerOnly = "format = 'Footer'\n";
const oldBorders = `${footerOnly}\n[editor.top_border]\nsymbol = '━'\n[editor.bottom_border]\nsymbol = '·'\n`;
const newBorders = `${footerOnly}\n[editor.top_border]\nsymbol = '='\n`;
const plain = (text: string) => text;
const editorTheme: EditorTheme = {
  borderColor: plain,
  selectList: { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain },
};
type Factory = NonNullable<ReturnType<ExtensionCommandContext["ui"]["getEditorComponent"]>>;

function editorContext(directory: string, mode: ExtensionCommandContext["mode"] = "tui") {
  const menu = createTuiHarness({ width: 100, rows: 40 });
  const base = createMockContext({
    mode,
    cwd: directory,
    sessionManager: SessionManager.inMemory(directory),
    custom: menu.custom,
    confirm: async () => true,
  });
  const ctx: ExtensionCommandContext = base.ctx;
  const terminal = new FullscreenTerminal();
  let renders = 0;
  const tui = {
    terminal,
    requestRender: () => {
      renders++;
    },
  } as unknown as TUI;
  const keys = getKeybindings() as ConstructorParameters<typeof CustomEditor>[2];
  const native = () => new CustomEditor(tui, editorTheme, keys, { embedWorkingStatus: true });
  let editor = native();
  editor.setText("draft");
  editor.focused = true;
  let factory: Factory | undefined;
  let switches = 0;
  let failInstall = false;
  ctx.ui.getEditorComponent = () => factory;
  ctx.ui.setEditorComponent = (value) => {
    switches++;
    factory = value;
    const text = editor.getText();
    editor = (value?.(tui, editorTheme, keys) ?? native()) as CustomEditor;
    editor.setText(text);
    editor.focused = true;
    if (value && failInstall) throw new Error("fixture failed after publishing editor factory");
  };
  return {
    ctx,
    menu,
    base,
    get editor() {
      return editor;
    },
    get factory() {
      return factory;
    },
    get switches() {
      return switches;
    },
    get renders() {
      return renders;
    },
    top: () => stripTerminalSequences(editor.render(30)[0] ?? ""),
    failNextInstall() {
      failInstall = true;
    },
    thirdParty: () => ctx.ui.setEditorComponent(native),
  };
}

async function fixture(
  raw: string,
  run: (env: {
    path: string;
    context: ReturnType<typeof editorContext>;
    emit(name: string, ctx?: ExtensionCommandContext): Promise<void>;
    command(): Promise<void>;
    directory: string;
  }) => Promise<void>,
) {
  initTheme("dark", false);
  const directory = mkdtempSync(join(tmpdir(), "starship-editor-lifecycle-"));
  const path = join(directory, "pi-starship.toml");
  writeFileSync(path, raw);
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  const mock = createMockPi();
  mock.rawPi.getThinkingLevel = () => "off";
  piStarship(mock.pi);
  const context = editorContext(directory);
  let activeContext = context.ctx;
  const emit = async (name: string, ctx: ExtensionCommandContext = context.ctx) => {
    if (name === "session_start") activeContext = ctx;
    for (const handler of mock.events.get(name) ?? []) await handler({}, ctx);
  };
  const command = mock.commands.get("starship");
  assert.ok(command);
  try {
    await run({
      path,
      context,
      emit,
      command: async () => {
        await command.handler("", context.ctx);
      },
      directory,
    });
  } finally {
    context.menu.dispose();
    await emit("session_shutdown", activeContext);
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function choose(menu: ReturnType<typeof createTuiHarness>, index = 0) {
  await menu.waitForOpen();
  for (let offset = 0; offset < index; offset++) menu.press("tui.select.down");
  menu.press("tui.select.confirm");
}

async function runMenu(
  context: ReturnType<typeof editorContext>,
  command: () => Promise<void>,
  drive: () => Promise<void>,
) {
  const running = command();
  try {
    await drive();
    context.menu.press("ctrl+c");
    await running;
  } finally {
    context.menu.dispose();
    await running;
  }
}

test("profile preview leaves the editor alone; applied profiles and History update it in place", async () => {
  await fixture(oldBorders, async ({ path, context, emit, command }) => {
    createProfile(path, "new", newBorders);
    await emit("session_start");
    const original = context.editor;
    original.handleInput("\x1b[D");
    const cursor = original.getCursor();
    assert.equal(context.top(), "━".repeat(30));
    assert.ok(original.render(30).some((line) => line.includes(CURSOR_MARKER)));
    const { menu } = context;
    await runMenu(context, command, async () => {
      await choose(menu, 2);
      await menu.waitForOpen();
      menu.press("tui.select.down");
      assert.equal(context.top(), "━".repeat(30));
    });
    assert.equal(readFileSync(path, "utf8"), oldBorders);
    assert.equal(context.editor, original);
    const rendersBeforeApply = context.renders;
    await runMenu(context, command, async () => {
      await choose(menu, 2);
      await choose(menu, 1);
      await choose(menu);
      await choose(menu);
      await menu.waitForOpen();
      assert.equal(context.top(), "=".repeat(30));
    });
    assert.equal(readFileSync(path, "utf8"), newBorders);
    assert.deepEqual(
      listHistory(path).map(({ rawDocument }) => rawDocument),
      [oldBorders],
    );
    assert.equal(context.editor, original);
    assert.ok(context.renders > rendersBeforeApply);
    assert.equal(original.getText(), "draft");
    assert.deepEqual(original.getCursor(), cursor);
    assert.equal(context.switches, 1);
    await runMenu(context, command, async () => {
      await choose(menu, 3);
      await choose(menu, 3);
      await choose(menu);
      await choose(menu, 1);
      await choose(menu);
      await menu.waitForOpen();
      assert.equal(context.top(), "━".repeat(30));
    });
    assert.equal(readFileSync(path, "utf8"), oldBorders);
    await emit("session_tree");
    assert.equal(context.editor, original);
    original.setText(Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n"));
    assert.match(context.top(), /↑ \d+ more/u);
    for (let index = 0; index < 40; index++) original.handleInput("\x1b[A");
    assert.match(stripTerminalSequences(original.render(30).at(-1) ?? ""), /↓ \d+ more/u);
  });
});

test("reload removing the tables restores the native editor but keeps the footer and text", async () => {
  await fixture(oldBorders, async ({ path, context, emit, command }) => {
    await emit("session_start");
    const footer = context.base.footer;
    assert.ok(footer && context.factory);
    writeFileSync(path, footerOnly);
    await runMenu(context, command, async () => {
      await choose(context.menu, 3);
      await choose(context.menu);
      await context.menu.waitForOpen();
      assert.equal(context.top(), "━".repeat(30));
      context.menu.press("tui.select.confirm");
      await context.menu.waitForOpen();
      assert.equal(context.top(), "─".repeat(30));
    });
    assert.equal(context.factory, undefined);
    assert.equal(context.editor.getText(), "draft");
    assert.equal(context.base.footer, footer);
    assert.equal(readFileSync(path, "utf8"), footerOnly);
  });
});

test("a reload failure restores the previous editor and retains exact external bytes", async () => {
  await fixture(footerOnly, async ({ path, context, emit, command }) => {
    await emit("session_start");
    assert.equal(context.switches, 0);
    context.failNextInstall();
    writeFileSync(path, oldBorders);
    await runMenu(context, command, async () => {
      await choose(context.menu, 3);
      await choose(context.menu);
      await choose(context.menu);
      await context.menu.waitForOpen();
    });
    assert.equal(context.factory, undefined);
    assert.equal(context.switches, 2);
    assert.equal(context.editor.getText(), "draft");
    assert.match(context.base.notifications.at(-1)?.message ?? "", /previous configuration was restored/u);
    assert.equal(readFileSync(path, "utf8"), oldBorders);
    assert.deepEqual(
      listHistory(path).map(({ rawDocument }) => rawDocument),
      [footerOnly],
    );
  });
});

test("editor conflicts and unavailable hooks are nonfatal, and only the session owner can release the editor", async () => {
  await fixture(oldBorders, async ({ path, context, emit, command, directory }) => {
    context.thirdParty();
    const thirdParty = context.factory;
    await emit("session_start");
    assert.equal(context.factory, thirdParty);
    assert.equal(context.switches, 1);
    assert.match(context.base.notifications.at(-1)?.message ?? "", /another extension/u);
    assert.ok(context.base.footer);
    await emit("session_shutdown");
    assert.equal(context.factory, thirdParty);

    context.ctx.ui.setEditorComponent(undefined);
    await emit("session_start");
    assert.equal(context.top(), "━".repeat(30));
    context.thirdParty();
    writeFileSync(path, newBorders);
    await runMenu(context, command, async () => {
      await choose(context.menu, 3);
      await choose(context.menu);
      await choose(context.menu);
      await context.menu.waitForOpen();
    });
    assert.equal(context.factory, thirdParty);
    assert.match(
      context.base.notifications.findLast(({ level }) => level === "warning")?.message ?? "",
      /another extension/u,
    );
    const replacement = editorContext(directory);
    await emit("session_start", replacement.ctx);
    assert.equal(context.factory, thirdParty);
    assert.equal(replacement.top(), "=".repeat(30));
    await emit("session_shutdown", context.ctx);
    assert.ok(replacement.factory);
    await emit("session_shutdown", replacement.ctx);
    assert.equal(replacement.factory, undefined);
    replacement.menu.dispose();

    const older = editorContext(directory);
    Reflect.deleteProperty(older.ctx.ui, "getEditorComponent");
    await emit("session_start", older.ctx);
    assert.equal(older.switches, 0);
    assert.match(older.base.notifications.at(-1)?.message ?? "", /Pi version.*editor hooks/u);
    assert.ok(older.base.footer);
    await emit("session_shutdown", older.ctx);
    older.menu.dispose();

    const nonTui = editorContext(directory, "rpc");
    await emit("session_start", nonTui.ctx);
    assert.equal(nonTui.switches, 0);
    assert.deepEqual(nonTui.base.notifications, []);
    await emit("session_shutdown", nonTui.ctx);
    nonTui.menu.dispose();
  });
});
