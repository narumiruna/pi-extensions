import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionCommandContext, ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  getOsc8LinkAtColumn,
  isFocusable,
  setCapabilityOverrides,
  setKeybindings,
  stripTerminalSequences,
  Text,
  type TUI,
  TuiAltScreen,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { runTask } from "@narumitw/pi-tui-kit";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { interactiveMarkdownTheme } from "../../../test/interactive-markdown.js";
import { scopeOverlayContext } from "../src/scope/ui.js";
import {
  agentDir,
  assistant,
  callTool,
  cleanupSmokeRoot,
  createFixture,
  createNativeSession,
  disposeNativeSession,
  sdk,
} from "./smoke-fixture.js";
import { createScopeUIHost, nativeKeys } from "./ui-host.js";

sdk.initTheme("dark", false);
const originalKeys = getKeybindings();
const theme = {
  fg: (_role: string, text: string) => text,
  bg: (_role: string, text: string) => text,
  bold: (text: string) => text,
} as unknown as Theme;
afterEach(() => setKeybindings(originalKeys));
afterAll(cleanupSmokeRoot);

it.for(["regular", "fullscreen"] as const)(
  "%s honors the configured viewer focus key without replacing the prompt",
  async (mode, { onTestFinished }) => {
    const path = join(agentDir, "pi-file-context.json");
    writeFileSync(path, JSON.stringify({ focusShortcut: "F7" }));
    onTestFinished(() => rmSync(path, { force: true }));
    const keys = nativeKeys();
    setKeybindings(keys);
    const host = createScopeUIHost(mode, keys, theme);
    const fixture = createFixture();
    const { session, errors } = await createNativeSession(fixture, { mode: "tui", uiContext: host.ui });
    const command = session.prompt("/files open ./outside.txt");
    try {
      const viewer = await host.waitForOpen();
      await command;
      const frame = () => host.screen().map(stripTerminalSequences).join("\n");
      expect(viewer?.handle?.isFocused()).toBe(true);
      expect(frame()).toContain("╭╴ outside.txt");
      expect(frame()).toContain("outside original");
      expect(host.calls).toEqual([expect.objectContaining({ overlay: true })]);
      host.send(" ");
      host.send("original");
      expect(frame()).toContain("1/1");
      expect(frame()).toContain("f7 focus");
      host.send("\x1b[17~");
      expect(viewer?.handle?.isFocused()).toBe(true);
      host.send("\x1b[18~");
      expect(viewer?.handle?.isFocused()).toBe(false);
      host.send("X");
      host.send("\x1b[18~");
      expect(viewer?.handle?.isFocused()).toBe(true);
      expect(frame()).toContain("1/1");
      host.send("\x1b");
      expect(viewer?.handle?.isFocused()).toBe(true);
      host.send("\x1b");
      expect(host.tui.hasOverlay()).toBe(false);
      expect(frame()).toContain("native promptX");
      expect(errors).toEqual([]);
      expect((await callTool(session, "write", { path: fixture.outside, content: "blocked" })).isError).toBe(true);
    } finally {
      await disposeNativeSession(session);
      await command;
      host.dispose();
    }
  },
);

it.for(["user", "assistant"])(
  "leaves Markdown labels in %s messages to Pi across renderer changes, reload, and shutdown",
  async (role, { onTestFinished }) => {
    setCapabilityOverrides({ hyperlinks: true });
    onTestFinished(() => setCapabilityOverrides({}));
    const keys = nativeKeys();
    setKeybindings(keys);
    const openUrl = vi.fn();
    const fixture = createFixture();
    const file = join(fixture.cwd, "README.md");
    writeFileSync(file, "# Local guide\n\nRead this document.");
    const fileUrl = pathToFileURL(file).href;
    const markdownTheme = await interactiveMarkdownTheme(fixture.cwd);
    const source = "See [README](./README.md) and [Web](https://example.test)";
    const document =
      role === "user"
        ? new sdk.UserMessageComponent(source, markdownTheme)
        : new sdk.AssistantMessageComponent(assistant([{ type: "text", text: source }]), false, markdownTheme);
    const copySelection = vi.fn(async () => true);
    const host = createScopeUIHost("fullscreen", keys, theme, { document, openUrl, copySelection });
    const regular = createScopeUIHost("regular", keys, theme);
    const { createInteractiveTuiReference } = await import(
      new URL("./modes/interactive/tui-renderer.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href
    );
    let current = host.tui;
    const reference = createInteractiveTuiReference(() => current);
    const setWidget = host.ui.setWidget;
    host.ui.setWidget = (key, content, options) => {
      if (typeof content === "function") setWidget(key, () => content(reference, theme), options);
      else setWidget(key, content, options);
    };
    const { session, errors } = await createNativeSession(fixture, { mode: "tui", uiContext: host.ui });
    try {
      host.attach(session, 1);
      host.resize(80, 24);
      const link = (label: string, href: string) => {
        const screen = host.screen();
        const row = screen.findIndex((line) => stripTerminalSequences(line).includes(label));
        const column = stripTerminalSequences(screen[row]).indexOf(label);
        expect(getOsc8LinkAtColumn(screen[row], column)).toBe(href);
        return (button: string, action: "M" | "m", delta = 0) =>
          host.send(`\x1b[<${button};${column + 1 + delta};${row + 1}${action}`);
      };
      expect(Reflect.get(host.tui, "openUrl")).toBe(openUrl);
      expect(host.widgets.has("files.links")).toBe(false);
      const readme = link("README", fileUrl);
      const web = link("Web", "https://example.test");
      readme("0", "M");
      readme("32", "M", 4);
      readme("0", "m", 4);
      web("0", "M");
      web("0", "m");
      expect(openUrl).toHaveBeenCalledExactlyOnceWith("https://example.test");
      readme("0", "M");
      readme("0", "m");
      expect(openUrl.mock.calls).toEqual([["https://example.test"], [fileUrl]]);
      current = regular.tui;
      host.screen();
      expect(Reflect.get(host.tui, "openUrl")).toBe(openUrl);
      current = host.tui;
      host.screen();
      expect(Reflect.get(host.tui, "openUrl")).toBe(openUrl);
      const prompt = host.screen().findIndex((line) => stripTerminalSequences(line).includes("native prompt"));
      host.click(7, prompt);
      host.send("X");
      expect(host.prompt.getText()).toBe("native Xprompt");
      await session.reload();
      expect(Reflect.get(host.tui, "openUrl")).toBe(openUrl);
      const reloaded = link("README", fileUrl);
      reloaded("0", "M");
      reloaded("0", "m");
      expect(openUrl.mock.calls).toEqual([["https://example.test"], [fileUrl], [fileUrl]]);
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      expect(host.calls).toEqual([]);
      expect(host.tui.hasOverlay()).toBe(false);
      expect(Reflect.get(host.tui, "openUrl")).toBe(openUrl);
      expect(Object.hasOwn(host.tui, "handleSelectionMouseEvent")).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await disposeNativeSession(session);
      regular.dispose();
      host.dispose();
    }
  },
);

it.each([12, 24, 32, 48])("keeps Pi's editor clickable and usable below an open file at %i rows", async (rows) => {
  const keys = nativeKeys();
  setKeybindings(keys);
  const host = createScopeUIHost("fullscreen", keys, theme);
  const { session, errors } = await createNativeSession(createFixture(), { mode: "tui", uiContext: host.ui });
  host.attach(session);
  host.resize(80, rows);
  const screen = () => host.screen().map(stripTerminalSequences);
  const promptRow = screen().findIndex((line) => line.includes("native prompt"));
  expect(promptRow).toBeGreaterThan(0);
  const submit = vi.fn();
  host.prompt.onSubmit = submit;
  const released = vi.fn();
  const command = session.prompt("/files open outside.txt").then(released);
  try {
    const viewer = await host.waitForOpen();
    await nextTurn();
    expect(released).toHaveBeenCalledOnce();
    const bounds = viewer?.handle?.getBounds();
    if (!bounds) throw new Error("Missing viewer");
    expect(bounds.row + bounds.height).toBeLessThan(promptRow);
    expect(screen()[promptRow]).toContain("native prompt");
    host.click(7, promptRow);
    expect(host.tui.getFocusedComponent()).toBe(host.prompt);
    host.send("X");
    host.send("\r");
    expect(submit).toHaveBeenCalledExactlyOnceWith("native Xprompt");
    expect(host.tui.getFocusedComponent()).toBe(host.prompt);
    expect(host.tui.hasOverlay()).toBe(true);
    host.send("new draft");
    host.click(bounds.col + 2, bounds.row + 1);
    expect(viewer?.handle?.isFocused()).toBe(true);
    host.send("\x1b");
    expect(host.tui.hasOverlay()).toBe(false);
    expect(host.prompt.getText()).toBe("new draft");
    expect(errors).toEqual([]);
  } finally {
    await disposeNativeSession(session);
    await command;
    host.dispose();
  }
});

it.for(["regular", "fullscreen"] as const)("keeps a modal %s file review attached to its command", async (mode) => {
  const keys = nativeKeys();
  setKeybindings(keys);
  const host = createScopeUIHost(mode, keys, theme);
  const { session, errors } = await createNativeSession(createFixture(), { mode: "tui", uiContext: host.ui });
  if (mode === "fullscreen") host.resize(23, 24);
  const released = vi.fn();
  const command = session.prompt("/files open outside.txt").then(released);
  try {
    const viewer = await host.waitForOpen();
    await nextTurn();
    expect(!!viewer?.handle).toBe(mode === "regular");
    expect(released).not.toHaveBeenCalled();
    host.send("\x1b");
    await command;
    expect(released).toHaveBeenCalledOnce();
    expect(host.tui.getFocusedComponent()).toBe(host.prompt);
    expect(errors).toEqual([]);
  } finally {
    await disposeNativeSession(session);
    await command;
    host.dispose();
  }
});

it("clips native drag highlights and copied text to the floating file, including reverse and outside drags", async () => {
  const keys = nativeKeys();
  setKeybindings(keys);
  const copySelection = vi.fn(async (_text: string) => true);
  const document = new Text("BEHIND".repeat(300), 0, 0);
  const host = createScopeUIHost("fullscreen", keys, theme, { document, copySelection });
  const fixture = createFixture();
  writeFileSync(join(fixture.cwd, "notes.txt"), "start here\n中間\nend here\n");
  const { session, errors } = await createNativeSession(fixture, { mode: "tui", uiContext: host.ui });
  const command = session.prompt("/files open notes.txt");
  try {
    const { tui } = host;
    if (!(tui instanceof TuiAltScreen)) throw new Error("Expected fullscreen");
    const viewer = await host.waitForOpen();
    const bounds = viewer?.handle?.getBounds();
    if (!bounds) throw new Error("Missing file window");
    const x = bounds.col + 1;
    const y = bounds.row + 1;
    function mouse(button: number, col: number, row: number, action = "M") {
      host.send(`\x1b[<${button};${col + 1};${row + 1}${action}`);
      host.screen();
    }
    host.send("\x1b[17~");
    expect(viewer?.handle?.isFocused()).toBe(true);
    const prompt = host.screen().findIndex((line) => stripTerminalSequences(line).includes("native prompt"));
    expect(prompt).toBeGreaterThan(bounds.row + bounds.height - 1);
    mouse(0, 4, prompt);
    mouse(0, 4, prompt, "m");
    expect(viewer?.handle?.isFocused()).toBe(false);
    mouse(0, x + 6, y);
    expect(viewer?.handle?.isFocused()).toBe(true);
    mouse(32, x + 2, y + 2);
    const middle = host.screen()[y + 1];
    expect(visibleWidth(middle.slice(0, middle.indexOf("\x1b[7m")))).toBe(x);
    expect(visibleWidth(middle.slice(0, middle.lastIndexOf("\x1b[27m")))).toBe(bounds.col + bounds.width - 1);
    mouse(0, x + 2, y + 2, "m");
    expect(copySelection).toHaveBeenCalledExactlyOnceWith("here\n中間\nend");
    tui.setCopyOnSelect(false);
    mouse(0, x + 2, y + 2);
    mouse(32, 0, 0);
    mouse(0, 0, 0, "m");
    expect(host.screen()[bounds.row]).not.toContain("\x1b[7m");
    expect(copySelection).toHaveBeenCalledTimes(1);
    host.send("\x18");
    expect(copySelection).toHaveBeenLastCalledWith("start here\n中間\nend");
    mouse(0, x + 6, y);
    mouse(32, 79, y + 2);
    mouse(0, 79, y + 2, "m");
    expect(await tui.copyActiveSelectionToClipboard()).toBe(true);
    expect(copySelection).toHaveBeenLastCalledWith("here\n中間\nend here");

    for (let click = 0; click < 3; click++) {
      mouse(0, x + 6, y + 2);
      if (click === 2) mouse(32, 0, y);
      mouse(0, click === 2 ? 0 : x + 6, click === 2 ? y : y + 2, "m");
    }
    host.send("\x18");
    expect(copySelection).toHaveBeenLastCalledWith("start here\n中間\nend here");
    host.resize(60, 24);
    host.screen();
    expect(tui.hasActiveSelection()).toBe(false);
    const resized = viewer?.handle?.getBounds();
    if (!resized) throw new Error("Missing resized file window");
    mouse(0, resized.col + 1, resized.row + 1);
    mouse(32, 59, 23);
    mouse(0, 59, 23, "m");
    expect(tui.hasActiveSelection()).toBe(true);
    host.send("\x18");
    const copied = copySelection.mock.calls.at(-1)?.[0];
    expect(copied).toContain("start here\n中間\nend here");
    expect(copied).not.toMatch(/BEHIND|│|╰|╯|native prompt/u);
    host.send("\x1b");
    await nextTurn();
    expect(tui.hasActiveSelection()).toBe(false);
    expect(Object.hasOwn(tui, "getSelectionBounds")).toBe(false);
    mouse(0, 0, 0);
    mouse(32, 5, 0);
    mouse(0, 5, 0, "m");
    expect(await tui.copyActiveSelectionToClipboard()).toBe(true);
    expect(copySelection).toHaveBeenLastCalledWith("BEHIND");
    expect(errors).toEqual([]);
  } finally {
    await disposeNativeSession(session);
    await command;
    host.dispose();
  }
});

async function openScope(host: ReturnType<typeof createScopeUIHost>, confirm = "\r") {
  const files = await host.waitForOpen();
  for (let index = 0; index < 6 && !host.screen().join("\n").includes("→ Manage edit scope"); index++) {
    host.send("\x1b[B");
  }
  expect(host.screen().join("\n")).toContain("→ Manage edit scope");
  host.send(confirm);
  const scope = await host.waitForOpen(files);
  expect(host.screen().join("\n")).toContain("Edit Scope");
  return scope;
}

it("keeps live context getters and UI receivers while requesting a bounded owned overlay", async () => {
  let idle = true;
  const component = { render: (_width: number) => ["content"], invalidate() {}, dispose: vi.fn() };
  const factory = vi.fn(() => component);
  const onHandle = vi.fn();
  const tui = { terminal: { rows: 24 } } as unknown as TUI;
  const keys = nativeKeys();
  const done = vi.fn();
  const custom = vi.fn(async function (
    this: ExtensionUIContext,
    received: Parameters<ExtensionUIContext["custom"]>[0],
    options: unknown,
  ) {
    return { ui: this, component: await received(tui, theme, keys, done), options };
  }) as unknown as ExtensionUIContext["custom"];
  const notify = vi.fn(function (this: ExtensionUIContext) {
    return this;
  });
  const ui = { custom, notify } as unknown as ExtensionUIContext;
  const ctx = {
    ui,
    get mode() {
      return idle ? "tui" : "rpc";
    },
    isIdle() {
      return idle;
    },
  } as unknown as ExtensionCommandContext;
  const adapted = scopeOverlayContext(ctx);
  const result = (await adapted.ui.custom(factory, { onHandle })) as {
    ui: ExtensionUIContext;
    component: typeof component;
    options: unknown;
  };
  expect(result.ui).toBe(ui);
  expect(result.options).toEqual({
    onHandle,
    overlay: true,
    overlayOptions: { anchor: "bottom-left", width: "100%", maxHeight: "100%", margin: 0 },
  });
  expect(factory).toHaveBeenCalledWith(tui, theme, keys, done);
  expect(result.component.render(80)).toEqual(["content"]);
  expect(result.component.render(0)).toEqual([]);
  expect(result.component.render(Number.NaN)).toEqual([]);
  result.component.dispose();
  expect(component.dispose.mock.contexts).toEqual([component]);
  expect(ctx.ui).toBe(ui);
  expect(ctx.ui.custom).toBe(custom);
  adapted.ui.notify("status");
  expect(notify.mock.contexts).toEqual([ui]);
  idle = false;
  expect(adapted.mode).toBe("rpc");
  expect(adapted.isIdle()).toBe(false);
});

it.each(["regular", "fullscreen"] as const)(
  "%s native rendering retains the selected file across constrained heights and arbitrary footer rows",
  async (mode) => {
    const keys = nativeKeys({ "tui.select.confirm": "f2", "tui.select.cancel": "f4" });
    setKeybindings(keys);
    const host = createScopeUIHost(mode, keys, theme);
    const fixture = createFixture();
    for (let index = 0; index < 18; index++)
      writeFileSync(join(fixture.cwd, `file-${String(index).padStart(2, "0")}`), "fixture");
    const { session, errors } = await createNativeSession(fixture, { mode: "tui", uiContext: host.ui });
    host.attach(session, 4);
    const command = session.prompt("/files");
    try {
      const scope = await openScope(host, "\x1bOQ");
      host.send("\x1bOQ"); // Remapped F2 opens the picker.
      const picker = await host.waitForOpen(scope);
      await host.pending();
      host.send("file-");
      for (let index = 0; index < 12; index++) host.send("\x1b[B");
      const evidence: Array<{ width: number; rows: number; screen: string[]; overlay: string[] }> = [];
      for (const rows of [1, 2, 3, 4, 5, 6, 7, 8, 12, 32, 7]) {
        for (const width of [80, 24, 8, 1]) {
          host.resize(width, rows);
          const screen = host.screen().map(stripVTControlCharacters);
          const bounds = picker?.handle?.getBounds();
          evidence.push({
            width,
            rows,
            screen,
            overlay: bounds ? screen.slice(bounds.row, bounds.row + bounds.height) : [],
          });
        }
      }
      host.send("\x03");
      await command;
      expect(errors).toEqual([]);
      expect(host.widgets.has("files")).toBe(true);
      expect(host.widgets.has("edit-scope")).toBe(false);
      expect(picker && isFocusable(picker.component) && picker.component.focused).toBe(false);
      for (const item of evidence) {
        expect(item.screen.length).toBeLessThanOrEqual(item.rows);
        expect(item.screen.every((line) => visibleWidth(line) <= item.width)).toBe(true);
        expect(item.overlay.length).toBeGreaterThan(0);
        if (item.width === 80) {
          expect(item.overlay.join("\n")).toContain("→ [ ] ");
          expect(item.overlay.join("\n")).toContain("file-12");
          if (item.rows >= 8) {
            expect(item.overlay[0]).toMatch(/^─+$/u);
            expect(item.overlay.at(-1)).toMatch(/^─+$/u);
          }
        }
      }
      expect(host.calls[0]).toBeUndefined(); // The Files manager occupies the editor area, not an overlay.
      const scopeCalls = host.calls.slice(1);
      expect(scopeCalls.length).toBeGreaterThanOrEqual(2);
      expect(
        scopeCalls.every(
          (options) =>
            JSON.stringify(options) ===
            JSON.stringify({
              overlay: true,
              overlayOptions: { anchor: "bottom-left", width: "100%", maxHeight: "100%", margin: 0 },
            }),
        ),
      ).toBe(true);
      expect((await callTool(session, "write", { path: fixture.outside, content: "blocked" })).isError).toBe(true);
    } finally {
      await disposeNativeSession(session);
      await command;
      host.dispose();
    }
  },
);

it.each(["regular", "fullscreen"] as const)(
  "%s native marking retains boundary and interior highlights across resize without committing the draft",
  async (mode) => {
    const keys = nativeKeys({ "tui.select.confirm": "f2", "tui.select.cancel": "f4" });
    setKeybindings(keys);
    const host = createScopeUIHost(mode, keys, theme);
    const fixture = createFixture();
    for (let index = 0; index < 18; index++)
      writeFileSync(join(fixture.cwd, `file-${String(index).padStart(2, "0")}`), "fixture");
    const originalScope = fixture.manager
      .getBranch()
      .filter((entry) => entry.type === "custom" && entry.customType === "scope-state");
    const { session, errors } = await createNativeSession(fixture, { mode: "tui", uiContext: host.ui });
    host.attach(session, 4);
    const command = session.prompt("/files");
    try {
      const scope = await openScope(host, "\x1bOQ");
      host.send("\x1bOQ");
      const picker = await host.waitForOpen(scope);
      await host.pending();
      host.send("file-");
      const evidence: Array<{ rows: number; expected: string; screen: string[]; overlay: string[] }> = [];
      const capture = (rows: number, expected: string) => {
        const screen = host.screen().map(stripVTControlCharacters);
        const bounds = picker?.handle?.getBounds();
        evidence.push({
          rows,
          expected,
          screen,
          overlay: bounds ? screen.slice(bounds.row, bounds.row + bounds.height) : [],
        });
      };
      for (const rows of [32, 8, 3, 12]) {
        host.resize(80, rows);
        host.send("\x1b[5~");
        host.send("\x1b[5~");
        host.send("\x1b[Z");
        capture(rows, "→ [x] file-00");
        host.send("\x1b[Z");
        capture(rows, "→ [ ] file-00");
        host.send("\x1b[A"); // Ordinary up still wraps to the last match.
        host.send("\t");
        capture(rows, "→ [x] file-17");
        host.send("\t");
        capture(rows, "→ [ ] file-17");
        host.send("\x1b[5~"); // Page up moves from index 17 to 7.
        host.send("\x1b[Z");
        capture(rows, "→ [ ] file-06");
      }
      host.send("\x03"); // Hard cancellation remains usable with Escape remapped.
      await command;
      expect(errors).toEqual([]);
      expect(
        fixture.manager.getBranch().filter((entry) => entry.type === "custom" && entry.customType === "scope-state"),
      ).toEqual(originalScope);
      for (const item of evidence) {
        expect(item.screen.length).toBeLessThanOrEqual(item.rows);
        expect(item.screen.every((line) => visibleWidth(line) <= 80)).toBe(true);
        expect(item.overlay.join("\n")).toContain(item.expected);
      }
      expect((await callTool(session, "write", { path: fixture.outside, content: "blocked" })).isError).toBe(true);
    } finally {
      await disposeNativeSession(session);
      await command;
      host.dispose();
    }
  },
);

it.each(["regular", "fullscreen"] as const)(
  "%s task overlays retain their label on tiny terminals and drain cancellation",
  async (mode) => {
    const keys = nativeKeys({ "tui.select.cancel": "f4" });
    setKeybindings(keys);
    const host = createScopeUIHost(mode, keys, theme);
    const { session } = await createNativeSession(createFixture(), { mode: "tui", uiContext: host.ui });
    host.attach(session);
    let release!: () => void;
    let signal: AbortSignal | undefined;
    const task = runTask(scopeOverlayContext({ mode: "tui", hasUI: true, ui: host.ui } as ExtensionCommandContext), {
      label: "Pending apply",
      task: async ({ signal: operation }) => {
        signal = operation;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });
    try {
      const mounted = await host.waitForOpen();
      const evidence: Array<{ rows: number; lines: string[] }> = [];
      for (const rows of [1, 2, 3, 4, 5, 6, 7, 32]) {
        host.resize(80, rows);
        const screen = host.screen().map(stripVTControlCharacters);
        const bounds = mounted?.handle?.getBounds();
        evidence.push({ rows, lines: bounds ? screen.slice(bounds.row, bounds.row + bounds.height) : [] });
      }
      host.send("\x03");
      expect(signal?.aborted).toBe(true);
      release();
      expect(await task).toEqual({ kind: "cancelled" });
      for (const item of evidence) {
        expect(item.lines.length).toBeLessThanOrEqual(item.rows);
        expect(item.lines.join("\n")).toContain("Pending apply");
        if (item.rows >= 5) {
          expect(item.lines[0]).toMatch(/^─+$/u);
          expect(item.lines.at(-1)).toMatch(/^─+$/u);
        }
      }
    } finally {
      release?.();
      await task;
      await disposeNativeSession(session);
      host.dispose();
    }
  },
);

it.each(["regular", "fullscreen"] as const)(
  "%s shutdown removes only Scope's overlay and leaves an unrelated focused overlay intact",
  async (mode) => {
    const keys = nativeKeys();
    setKeybindings(keys);
    const host = createScopeUIHost(mode, keys, theme);
    const { session, errors } = await createNativeSession(createFixture(), { mode: "tui", uiContext: host.ui });
    host.attach(session);
    const command = session.prompt("/files");
    try {
      const scope = await openScope(host);
      host.screen();
      const other = host.tui.showOverlay(new Text("Unrelated overlay", 0, 0), { width: 24, anchor: "top-right" });
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
      await command;
      const painted = host.screen().map(stripVTControlCharacters).join("\n");
      expect(scope?.handle).toBeDefined();
      expect(scope?.handle?.getBounds()).toBeUndefined();
      expect(scope?.handle?.isFocused()).toBe(false);
      expect(other.isHidden()).toBe(false);
      expect(other.isFocused()).toBe(true);
      expect(painted).toContain("Unrelated overlay");
      expect(host.widgets.has("files")).toBe(false);
      expect(host.widgets.has("edit-scope")).toBe(false);
      expect(errors).toEqual([]);
      other.hide();
    } finally {
      await disposeNativeSession(session);
      await command;
      host.dispose();
    }
  },
);
