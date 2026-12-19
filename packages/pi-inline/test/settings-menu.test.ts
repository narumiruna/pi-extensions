import { stripVTControlCharacters } from "node:util";
import {
  type KeybindingsManager as AppKeybindings,
  type ExtensionCommandContext,
  type ExtensionUIContext,
  initTheme,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  type Component,
  getKeybindings,
  type KeybindingsConfig,
  KeybindingsManager,
  setKeybindings,
  type TUI,
  TUI_KEYBINDINGS,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { showInlineSettings } from "../src/settings-menu.js";

type MenuOptions = Parameters<typeof showInlineSettings>[1];
type MenuComponent = Component & { dispose?(): void; waitForPending?(): Promise<void> };

const originalKeybindings = getKeybindings();
const DOWN = "\x1b[B";
const ENTER = "\r";
const CANCEL = "\x1b";
const HARD_CANCEL = "\x03";
const text = (lines: readonly string[]) => lines.map(stripVTControlCharacters).join("\n");

beforeAll(() => initTheme("dark"));
afterEach(() => setKeybindings(originalKeybindings));

async function openMenu(options: Partial<MenuOptions> = {}, bindings?: KeybindingsConfig) {
  const notify = vi.fn();
  const setWikilinks = vi.fn();
  const saveCodeBlockCopyMode = vi.fn<MenuOptions["saveCodeBlockCopyMode"]>().mockResolvedValue(true);
  const saveCodeBlockCopyButtonPosition = vi
    .fn<MenuOptions["saveCodeBlockCopyButtonPosition"]>()
    .mockResolvedValue(true);
  const closed = vi.fn();
  const requestRender = vi.fn();
  const terminal = { rows: 24 };
  const tui = { terminal, requestRender } as unknown as TUI;
  const theme = {
    bold: (line: string) => line,
    fg: (role: string, line: string) => (role === "border" ? `\x1b[35m${line}\x1b[39m` : line),
  } as Theme;
  const keybindings = new KeybindingsManager(TUI_KEYBINDINGS, bindings) as AppKeybindings;
  setKeybindings(keybindings);
  const mounted = Promise.withResolvers<MenuComponent>();
  const custom: ExtensionUIContext["custom"] = <T>(factory: Parameters<ExtensionUIContext["custom"]>[0]) => {
    const done = Promise.withResolvers<T>();
    let component: MenuComponent | undefined;
    const created = factory(tui, theme, keybindings, (result) => {
      closed(result);
      done.resolve(result as T);
      component?.dispose?.();
    });
    void Promise.resolve(created).then((value) => {
      component = value;
      mounted.resolve(component);
    }, mounted.reject);
    return done.promise;
  };
  const ctx = { mode: "tui", hasUI: true, ui: { custom, notify } } as unknown as ExtensionCommandContext;
  const result = showInlineSettings(ctx, {
    signal: new AbortController().signal,
    wikilinks: true,
    saveBlocked: false,
    codeBlockCopyMode: "button",
    codeBlockCopyButtonPosition: "left",
    saveCodeBlockCopyMode,
    saveCodeBlockCopyButtonPosition,
    setWikilinks,
    ...options,
  });
  const component = await mounted.promise;
  const send = (...keys: string[]) => {
    for (const data of keys) component.handleInput?.(data);
  };
  return {
    component,
    terminal,
    result,
    send,
    closed,
    notify,
    requestRender,
    setWikilinks,
    saveCodeBlockCopyMode,
    saveCodeBlockCopyButtonPosition,
  };
}

function click(component: MenuComponent, x: number, y: number) {
  return component.handleMouse?.({
    type: "click",
    button: "left",
    x,
    y,
    screenX: x,
    screenY: y,
    width: 60,
    height: 24,
    shift: false,
    alt: false,
    ctrl: false,
  });
}

test("applies copy settings in place and keeps the selected value after a failed save", async () => {
  const menu = await openMenu({ codeBlockCopyMode: "click" });
  menu.send(DOWN);
  expect(text(menu.component.render(80))).toMatch(/Code Block Copy +Click block/u);
  menu.send(ENTER);
  await vi.waitFor(() => expect(text(menu.component.render(80))).toMatch(/Code Block Copy +Copy button/u));
  expect(menu.closed).not.toHaveBeenCalled();
  menu.saveCodeBlockCopyMode.mockRejectedValueOnce(new Error("write failed"));
  menu.send(ENTER);
  await vi.waitFor(() => expect(menu.notify).toHaveBeenCalledExactlyOnceWith("write failed", "error"));
  expect(text(menu.component.render(80))).toMatch(/Code Block Copy +Copy button/u);
  menu.send(ENTER);
  await vi.waitFor(() => expect(text(menu.component.render(80))).toMatch(/Code Block Copy +Off/u));
  menu.send(HARD_CANCEL);
  await menu.result;
  expect(menu.saveCodeBlockCopyMode.mock.calls.map(([mode]) => mode)).toEqual(["button", "off", "off"]);
});

test("saves the button position independently without closing the menu", async () => {
  const menu = await openMenu({ codeBlockCopyMode: "off" });
  menu.send(DOWN, DOWN);
  expect(text(menu.component.render(100))).toMatch(/Copy Button Position +Left/u);
  menu.send(ENTER);
  await vi.waitFor(() => expect(text(menu.component.render(100))).toMatch(/Copy Button Position +Right/u));
  expect(menu.closed).not.toHaveBeenCalled();
  expect(menu.saveCodeBlockCopyMode).not.toHaveBeenCalled();
  expect(menu.saveCodeBlockCopyButtonPosition).toHaveBeenCalledExactlyOnceWith("right", expect.any(AbortSignal));
  menu.saveCodeBlockCopyButtonPosition.mockRejectedValueOnce(new Error("write failed"));
  menu.send(ENTER);
  await vi.waitFor(() => expect(menu.notify).toHaveBeenCalledExactlyOnceWith("write failed", "error"));
  expect(text(menu.component.render(100))).toMatch(/Copy Button Position +Right/u);
  menu.send(CANCEL);
  await menu.result;
});

test("omits retired settings and supports remapped keys", async () => {
  const menu = await openMenu({}, { "tui.select.down": "j", "tui.select.confirm": "f2" });
  expect(text(menu.component.render(100))).not.toMatch(/Copy Button Style|Prompt Hint/u);
  menu.send("j", "j");
  expect(text(menu.component.render(100))).toMatch(/Copy Button Position +Left/u);
  menu.send("\x1bOQ");
  await menu.component.waitForPending?.();
  expect(menu.saveCodeBlockCopyButtonPosition).toHaveBeenCalledExactlyOnceWith("right", expect.any(AbortSignal));
  expect(text(menu.component.render(100))).toMatch(/Copy Button Position +Right/u);
  menu.send(HARD_CANCEL);
  await menu.result;
});

test("renders a bounded frame and routes clicks to the visible setting", async () => {
  const menu = await openMenu();
  const frame = menu.component.render(60);
  expect(frame[0]).toBe(`\x1b[35m${"─".repeat(60)}\x1b[39m`);
  expect(frame.at(-1)).toBe(frame[0]);
  menu.send(" ", DOWN);
  expect(menu.setWikilinks).toHaveBeenCalledExactlyOnceWith(false);
  expect(menu.saveCodeBlockCopyMode).not.toHaveBeenCalled();
  menu.terminal.rows = 4;
  menu.component.invalidate();
  expect(menu.component.render(0).every((line) => visibleWidth(line) === 0)).toBe(true);
  expect(menu.component.render(1).every((line) => visibleWidth(line) <= 1)).toBe(true);
  expect(text(menu.component.render(60))).toMatch(/^→ Code Block Copy/u);
  click(menu.component, 1, 0);
  await menu.component.waitForPending?.();
  expect(menu.saveCodeBlockCopyMode).toHaveBeenCalledExactlyOnceWith("off", expect.any(AbortSignal));
  menu.send(CANCEL);
  await menu.result;
});

test.for([
  { cancelKey: CANCEL, bindings: undefined },
  { cancelKey: "\x18", bindings: { "tui.select.cancel": "ctrl+x" } },
])("ignores configured cancel only while saving", async ({ cancelKey, bindings }) => {
  const started = Promise.withResolvers<AbortSignal>();
  const saved = Promise.withResolvers<boolean>();
  const menu = await openMenu(
    {
      saveCodeBlockCopyMode(_mode, signal) {
        started.resolve(signal);
        return saved.promise;
      },
    },
    bindings as KeybindingsConfig | undefined,
  );
  menu.send(DOWN, ENTER);
  const signal = await started.promise;
  menu.send(cancelKey);
  expect(menu.closed).not.toHaveBeenCalled();
  expect(signal.aborted).toBe(false);
  saved.resolve(true);
  await menu.component.waitForPending?.();
  expect(menu.closed).not.toHaveBeenCalled();
  menu.send(cancelKey);
  await menu.result;
});

test("hard-cancels immediately and drains an in-flight copy save", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const saved = Promise.withResolvers<boolean>();
  const menu = await openMenu({
    saveCodeBlockCopyMode(_mode, signal) {
      started.resolve(signal);
      return saved.promise;
    },
  });
  menu.send(DOWN, ENTER);
  const signal = await started.promise;
  menu.send(HARD_CANCEL);
  expect(menu.closed).toHaveBeenCalledOnce();
  expect(signal.aborted).toBe(true);
  saved.resolve(true);
  await menu.result;
});

test("keeps invalid-file settings read-only but allows Wikilinks to change", async () => {
  const menu = await openMenu({ saveBlocked: true });
  expect(text(menu.component.render(60))).toContain("Repair pi-inline.json");
  menu.send(ENTER, DOWN, ENTER, DOWN, ENTER, CANCEL);
  await menu.result;
  expect(menu.saveCodeBlockCopyMode).not.toHaveBeenCalled();
  expect(menu.saveCodeBlockCopyButtonPosition).not.toHaveBeenCalled();
  expect(menu.setWikilinks).toHaveBeenCalledExactlyOnceWith(false);
});

test("host disposal cancels and drains the save without calling done", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const released = Promise.withResolvers<boolean>();
  const menu = await openMenu({
    saveCodeBlockCopyMode(_mode, signal) {
      started.resolve(signal);
      return released.promise;
    },
  });
  menu.send(DOWN, ENTER);
  const signal = await started.promise;
  menu.component.dispose?.();
  expect(signal.aborted).toBe(true);
  const completed = vi.fn();
  void menu.result.then(completed);
  await Promise.resolve();
  expect(completed).not.toHaveBeenCalled();
  released.resolve(true);
  await menu.result;
  expect(menu.closed).not.toHaveBeenCalled();
  expect(menu.notify).not.toHaveBeenCalled();
});
