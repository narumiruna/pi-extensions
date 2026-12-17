import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { type Api, createAssistantMessageEventStream, type Model } from "@earendil-works/pi-ai";
import { type ExtensionCommandContext, initTheme, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  CURSOR_MARKER,
  Editor,
  getKeybindings,
  KeybindingsManager,
  type OverlayHandle,
  setKeybindings,
  type TUI,
  TUI_KEYBINDINGS,
  TuiAltScreen,
  TuiMainScreen,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { FullscreenTerminal } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import { runBtwThread } from "../src/btw.js";
import { BtwFloatingFrame, type FloatingPage } from "../src/floating-frame.js";
import { runBtwFloating } from "../src/floating-ui.js";
import { BtwAnsweringView, BtwTranscriptPager, type TranscriptPagerAction } from "../src/transcript-pager.js";
import { appearanceTheme, editorTheme, response } from "./native-appearance-support.js";

const theme = appearanceTheme("dark");

const ESC = "\u001b";
const CTRL_C = "\u0003";
const F4 = `${ESC}OS`;
const F5 = `${ESC}[15~`;
const F6 = `${ESC}[17~`;
const F7 = `${ESC}[18~`;
const F8 = `${ESC}[19~`;
const F10 = `${ESC}[21~`;
const F11 = `${ESC}[23~`;

type Custom = ExtensionCommandContext["ui"]["custom"];

function harness(
  mode: TUI["mode"],
  keybindings = new KeybindingsManager(TUI_KEYBINDINGS),
  withEditor = false,
  usableHandle = true,
) {
  initTheme("dark");
  const oldKeys = getKeybindings();
  setKeybindings(keybindings);
  const terminal = new FullscreenTerminal();
  terminal.rows = 30;
  terminal.columns = 100;
  const openedUrls: string[] = [];
  const parent =
    mode === "fullscreen"
      ? new TuiAltScreen(terminal, undefined, undefined, { openUrl: (url) => openedUrls.push(url) })
      : new TuiMainScreen(terminal);
  parent.addChild({ render: () => ["Main conversation"], invalidate() {} });
  const native = withEditor ? new Editor(parent, editorTheme(theme)) : undefined;
  if (native) {
    native.setText("main draft");
    native.onSubmit = () => {};
  }
  const main = native ?? { render: () => [], invalidate() {}, handleInput() {} };
  parent.addChild(main);
  parent.setFocus(main);
  parent.start();
  const controller = new AbortController();
  let overlay: OverlayHandle | undefined;
  let host: Awaited<ReturnType<Parameters<Custom>[0]>> | undefined;
  let opened = 0;
  let closed = 0;
  const custom: Custom = async (factory, options) => {
    const result = Promise.withResolvers<unknown>();
    opened++;
    let done = false;
    host = await factory(parent, theme, keybindings as Parameters<typeof factory>[2], (value) => {
      if (done) return;
      done = true;
      closed++;
      overlay?.hide();
      host?.dispose?.();
      result.resolve(value);
    });
    if (!done) {
      const opts = options?.overlayOptions;
      overlay = parent.showOverlay(host, typeof opts === "function" ? opts() : opts);
      options?.onHandle?.(
        usableHandle ? overlay : Object.defineProperty({ ...overlay }, "unfocus", { value: undefined }),
      );
    }
    return result.promise as never;
  };
  let editor = "main draft";
  const statusWrites: string[] = [];
  const ctx = {
    mode: "tui",
    hasUI: true,
    signal: controller.signal,
    ui: {
      custom,
      getEditorText: () => native?.getText() ?? editor,
      setEditorText: (value: string) => {
        native?.setText(value);
        editor = value;
      },
      setStatus: (key: string) => {
        statusWrites.push(key);
      },
    },
  } as unknown as ExtensionCommandContext;
  return {
    ctx,
    controller,
    parent,
    terminal,
    main,
    statusWrites,
    openedUrls,
    mouse(button: number, col: number, row: number, suffix = "M") {
      terminal.input(`${ESC}[<${button};${col + 1};${row + 1}${suffix}`);
    },
    get host() {
      assert.ok(host);
      return host;
    },
    get closes() {
      return closed;
    },
    get opens() {
      return opened;
    },
    bounds() {
      parent.renderNow();
      const bounds = overlay?.getBounds();
      assert.ok(bounds);
      return bounds;
    },
    disposeHost() {
      overlay?.hide();
      host?.dispose?.();
      host?.dispose?.();
    },
    dispose() {
      controller.abort();
      parent.stop();
      setKeybindings(oldKeys);
    },
  };
}

function runSwitchable(h: ReturnType<typeof harness>, overrides?: Parameters<typeof runBtwFloating>[2]) {
  const ready = Promise.withResolvers<void>();
  const pagerReady = Promise.withResolvers<BtwTranscriptPager>();
  const running = runBtwFloating(
    h.ctx,
    async (ctx) => {
      await ctx.ui.custom((tui, theme, keys, done) => {
        const turns = Array.from({ length: 24 }, (_, index) => ({
          kind: "answered" as const,
          question: `Q${index}`,
          answer: `A${index}`,
          response: response(`A${index}`),
        }));
        const pager = new BtwTranscriptPager(tui, theme, turns, done, { keybindings: keys, initialQuestion: "aside" });
        pagerReady.resolve(pager);
        return pager;
      });
    },
    overrides,
    ready.resolve,
  );
  return { running, ready: ready.promise, pager: pagerReady.promise };
}

for (const mode of ["regular", "fullscreen"] as const) {
  test(`floating BTW switches to the real ${mode} editor and back without changing the thread`, async () => {
    const h = harness(mode, undefined, true);
    const { running, ready, pager } = runSwitchable(h, {
      switchPane: "f6",
      moveResizeWindow: "f10",
      minimizeWindow: "f4",
    });
    try {
      await ready;
      const page = await pager;
      const initial = h.bounds();
      const title = () => stripVTControlCharacters(h.host.render(h.bounds().width)[0] ?? "");
      const normalTitle = /^╭╴ BTW[ ╶─−□×]+╮$/u;
      assert.match(title(), normalTitle);
      h.terminal.input(`${ESC}[6~`);
      const scrollTop = page.getPrimaryScrollView().scrollTop;
      assert.ok(scrollTop > 0);
      h.terminal.input(F10);
      assert.match(title(), normalTitle);
      h.terminal.input(`${ESC}[C`);
      const normal = h.bounds();
      assert.deepEqual(normal, { ...initial, col: initial.col + 1 });
      h.terminal.input(F6);
      assert.equal(h.parent.getFocusedComponent(), h.main);
      assert.equal(page.focused, false);
      assert.deepEqual(h.bounds(), normal);
      assert.match(title(), normalTitle);
      assert.match(h.host.render(normal.width).map(stripVTControlCharacters).join("\n"), /aside/);
      h.terminal.input("X");
      assert.equal(h.ctx.ui.getEditorText(), "main draftX");
      assert.equal(h.closes, 0);
      await setImmediate();
      assert.deepEqual(h.statusWrites, []);
      h.terminal.input(F6);
      assert.equal(page.focused, true);
      assert.deepEqual(h.bounds(), normal);
      assert.match(h.host.render(normal.width).map(stripVTControlCharacters).join("\n"), /aside/);
      assert.equal(page.getPrimaryScrollView().scrollTop, scrollTop);
      h.terminal.input(F5);
      const maximized = h.bounds();
      assert.equal(maximized.height, 30);
      assert.match(title(), /^╭╴ BTW[ ╶─−❐×]+╮$/u);
      h.terminal.input(F6);
      assert.equal(h.parent.getFocusedComponent(), h.main);
      assert.deepEqual(h.bounds(), maximized);
      h.terminal.input(F6);
      assert.deepEqual(h.bounds(), maximized);
      h.terminal.input(F4);
      const minimized = h.bounds();
      assert.equal(minimized.row, 29);
      assert.equal(minimized.height, 1);
      assert.match(title(), /^╶ BTW[ +×]+╴$/u);
      assert.equal(h.parent.getFocusedComponent(), h.host);
      h.terminal.input(F6);
      assert.equal(h.parent.getFocusedComponent(), h.main);
      assert.deepEqual(h.bounds(), minimized);
      h.terminal.input(F6);
      assert.equal(h.parent.getFocusedComponent(), h.host);
      assert.deepEqual(h.bounds(), minimized);
      assert.equal(page.focused, false);
      h.terminal.input(F4);
      assert.deepEqual(h.bounds(), maximized);
      assert.equal(page.focused, true);
      h.terminal.input(CTRL_C);
      await running;
      assert.equal(h.parent.getFocusedComponent(), h.main);
      h.terminal.input(F6);
      assert.equal(h.parent.getFocusedComponent(), h.main);
    } finally {
      h.dispose();
      await running;
    }
  });

  test(`floating BTW in ${mode} Pi keeps its rectangle, edit keys, and draft across pages`, async () => {
    const keys = new KeybindingsManager(TUI_KEYBINDINGS, {
      "tui.input.submit": "ctrl+s",
      "tui.altScreen.search": "f10",
      "tui.select.cancel": "ctrl+g",
    });
    const h = harness(mode, keys);
    const sibling = h.parent.showOverlay({ render: () => ["Not BTW"], invalidate() {} }, { width: 7 });
    const turns = Array.from({ length: 24 }, (_, i) => ({
      kind: "answered" as const,
      question: `Q${i}`,
      answer: `A${i}`,
      response: response(`A${i}`),
    }));
    const composer = Promise.withResolvers<BtwTranscriptPager>();
    const review = Promise.withResolvers<() => void>();
    const received: TranscriptPagerAction[] = [];
    let reviewDisposals = 0;
    const running = runBtwFloating(
      h.ctx,
      async (ctx) => {
        received.push(
          await ctx.ui.custom<TranscriptPagerAction>((tui, themed, keys, done) => {
            const pager = new BtwTranscriptPager(tui, themed, turns, done, {
              keybindings: keys,
              initialQuestion: " draft",
            });
            queueMicrotask(() => composer.resolve(pager));
            return pager;
          }),
        );
        await ctx.ui.custom<void>((_tui, _theme, _keys, done) => {
          queueMicrotask(() => review.resolve(done));
          return {
            render: () => ["Nested review"],
            invalidate() {},
            dispose: () => {
              reviewDisposals++;
            },
          };
        });
      },
      { exit: "ctrl+q", moveResizeWindow: "f11" },
    );
    try {
      const page = await composer.promise;
      assert.deepEqual(h.bounds(), { row: 4, col: 15, width: 70, height: 21 });
      assert.match(stripVTControlCharacters(h.host.render(70)[0] ?? ""), /^╭╴ BTW[ ╶─−□×]+╮$/u);
      assert.equal(page.focused, true);
      assert.ok(h.host.render(70).some((line) => line.includes(CURSOR_MARKER)));
      h.terminal.input(`${ESC}[6~`);
      assert.ok(page.getPrimaryScrollView().scrollTop > 0);
      h.terminal.input(F11);
      assert.equal(page.focused, false);
      h.terminal.input(`${ESC}[C`);
      h.terminal.input(`${ESC}[B`);
      h.terminal.input(`${ESC}[1;2C`);
      h.terminal.input(`${ESC}[1;2B`);
      assert.deepEqual(h.bounds(), { row: 5, col: 16, width: 71, height: 22 });
      h.terminal.input("\u0007");
      assert.equal(page.focused, true);
      h.terminal.input("\u007f");
      h.terminal.input(`${ESC}[200~字${ESC}[201~`);
      h.terminal.input("\u0013");
      await review.promise;
      assert.deepEqual(received, [{ kind: "submit", question: "draf字" }]);
      assert.deepEqual(h.bounds(), { row: 5, col: 16, width: 71, height: 22 });
      assert.match(h.host.render(71).join("\n"), /Nested review/);
      h.terminal.input(CTRL_C);
      await running;
      assert.equal(reviewDisposals, 1);
      assert.equal(h.opens, 1);
      assert.equal(h.closes, 1);
      assert.equal(sibling.isFocused(), true);
      assert.equal(h.ctx.ui.getEditorText(), "main draft");
      assert.deepEqual(
        h.terminal.events.map(({ name }) => name),
        ["start"],
      );
    } finally {
      h.dispose();
      await running;
    }
  });
}

test.for([true, false])(
  "fullscreen mouse transfers focus without a switch override (reserved: %s)",
  async (reserved) => {
    const keys = new KeybindingsManager({
      ...TUI_KEYBINDINGS,
      "app.test": { defaultKeys: reserved ? ["f6", "f7", "f8"] : [] },
    });
    const h = harness("fullscreen", keys, true);
    const tui = h.parent;
    assert.ok(tui instanceof TuiAltScreen);
    const bold = vi.spyOn(theme, "bold").mockImplementation((line) => `${ESC}[1m${line}${ESC}[22m`);
    const { running, ready, pager } = runSwitchable(h);
    let readyForMainInput = false;
    void ready.then(() => {
      readyForMainInput = true;
    });
    const click = (col: number, row: number) => {
      h.mouse(0, col, row);
      h.mouse(0, col, row, "m");
    };
    try {
      const page = await pager;
      await setImmediate();
      const initial = h.bounds();
      const header = () => tui.getScreenLines()[initial.row] ?? "";
      const activeBorder = theme.fg("accent", "╭╴");
      const inactiveBorder = theme.fg("border", "╭╴");
      assert.notEqual(activeBorder, inactiveBorder);
      assert.ok(header().includes(activeBorder) && header().includes(`${ESC}[1m BTW${ESC}[22m`));
      const editorRow = tui.getScreenLines().findIndex((line) => stripVTControlCharacters(line).includes("main draft"));
      assert.ok(editorRow >= 0);
      click(4, editorRow);
      assert.equal(tui.getFocusedComponent(), h.main, "an exposed editor click transfers keyboard focus");
      await vi.waitFor(() => {
        assert.ok(header().includes(inactiveBorder));
        assert.ok(!header().includes(`${ESC}[1m BTW${ESC}[22m`));
      });
      h.terminal.input("x");
      assert.equal(h.ctx.ui.getEditorText(), "mainx draft");
      assert.equal(page.focused, false);
      assert.deepEqual(h.bounds(), initial);
      assert.ok(tui.getScreenLines().some((line) => stripVTControlCharacters(line).includes("aside")));
      click(initial.col + 3, initial.row);
      await vi.waitFor(() => {
        assert.ok(header().includes(activeBorder));
        assert.ok(header().includes(`${ESC}[1m BTW${ESC}[22m`));
      });
      h.terminal.input("y");
      assert.equal(tui.getFocusedComponent(), h.host);
      assert.deepEqual(h.bounds(), initial);
      assert.match(h.host.render(initial.width).join("\n"), /asidey/);
      assert.equal(readyForMainInput, true, "the first floating page releases Pi's main input without a switch key");
    } finally {
      bold.mockRestore();
      h.dispose();
      await running;
    }
  },
);

test.for(["transcript", "composer", "footer", "blank"] as const)(
  "fullscreen clicking the floating %s returns keyboard focus without a switch key",
  async (region) => {
    const h = harness("fullscreen", undefined, true);
    const tui = h.parent;
    assert.ok(tui instanceof TuiAltScreen);
    const { running, ready, pager } = runSwitchable(h);
    try {
      await ready;
      const page = await pager;
      const bounds = h.bounds();
      h.terminal.input(`${ESC}[6~`);
      const scrollTop = page.getPrimaryScrollView().scrollTop;
      assert.ok(scrollTop > 0);
      tui.renderNow();
      const screen = tui.getScreenLines().map(stripVTControlCharacters);
      const mainRow = screen.findIndex((line) => line.includes("main draft"));
      assert.ok(mainRow >= 0);
      h.mouse(0, 4, mainRow);
      h.mouse(0, 4, mainRow, "m");
      assert.equal(tui.getFocusedComponent(), h.main);

      const text = region === "composer" ? /aside/ : region === "footer" ? /Enter send/ : /\bA\d+\b/;
      const row = screen.findIndex(
        (line, y) => y > bounds.row && y < bounds.row + bounds.height - 1 && text.test(line),
      );
      const line = screen[row];
      const match = line?.match(text);
      assert.ok(match?.index !== undefined && line !== undefined, `painted ${region} target`);
      const col = region === "blank" ? bounds.col + bounds.width - 3 : visibleWidth(line.slice(0, match.index));
      assert.ok(col > bounds.col && col < bounds.col + bounds.width - 1);
      if (region === "blank") assert.equal(line[col], " ");

      const mouseHandler = vi.spyOn(h.host, "handleMouse");
      h.mouse(0, col, row);
      assert.ok(tui.getFocusedComponent() === h.main, "the body press stays available for text selection");
      h.mouse(0, col, row, "m");
      assert.ok(mouseHandler.mock.calls.some(([event]) => event.type === "click" && event.button === "left"));
      assert.ok(tui.getFocusedComponent() === h.host, `clicking the ${region} focuses BTW`);
      h.terminal.input("!");
      assert.match(h.host.render(bounds.width).map(stripVTControlCharacters).join("\n"), /aside!/);
      assert.equal(h.ctx.ui.getEditorText(), "main draft");
      assert.equal(page.getPrimaryScrollView().scrollTop, scrollTop);
      assert.deepEqual(h.bounds(), bounds);
    } finally {
      h.dispose();
      await running;
    }
  },
);

test("fullscreen floating body preserves native links and text selection", async () => {
  const h = harness("fullscreen", undefined, true);
  const tui = h.parent;
  assert.ok(tui instanceof TuiAltScreen);
  tui.setCopyOnSelect(false);
  const ready = Promise.withResolvers<void>();
  const url = "https://example.com/docs";
  const running = runBtwFloating(
    h.ctx,
    (ctx) =>
      ctx.ui.custom(() => ({
        render: () => [`select these words ${ESC}]8;;${url}\u0007documentation${ESC}]8;;\u0007`],
        invalidate() {},
      })),
    undefined,
    ready.resolve,
  );
  const click = (col: number, row: number, button = 0) => {
    h.mouse(button, col, row);
    h.mouse(button, col, row, "m");
  };
  try {
    await ready.promise;
    const bounds = h.bounds();
    const mainRow = tui.getScreenLines().findIndex((line) => stripVTControlCharacters(line).includes("main draft"));
    assert.ok(mainRow >= 0);
    click(4, mainRow);
    assert.ok(tui.getFocusedComponent() === h.main);

    const col = bounds.col + 1;
    const row = bounds.row + 1;
    click(col, row, 2);
    assert.ok(tui.getFocusedComponent() === h.main, "secondary clicks leave focus alone");
    h.mouse(0, col, row);
    h.mouse(32, col + 8, row);
    h.mouse(0, col + 8, row, "m");
    assert.ok(tui.hasActiveSelection(), "dragging selects text in the floating frame");
    assert.ok(tui.getFocusedComponent() === h.main, "dragging leaves focus alone");

    const linkCol = col + "select these words ".length;
    click(linkCol, row);
    assert.deepEqual(h.openedUrls, [url]);
    assert.ok(tui.getFocusedComponent() === h.main, "native hyperlink activation takes precedence");
    click(linkCol, row);
    assert.ok(tui.hasActiveSelection(), "a double click can select the link text");
    assert.ok(tui.getFocusedComponent() === h.main);
    click(linkCol, row);
    assert.ok(tui.hasActiveSelection(), "a triple click can select the line");
    assert.ok(tui.getFocusedComponent() === h.main);
    assert.deepEqual(h.openedUrls, [url]);
  } finally {
    h.dispose();
    await running;
  }
});

test.for([
  { action: "close", key: CTRL_C },
  { action: "bring to main", key: "\x12" },
])("floating BTW tracks paste across editor focus before $action", async ({ key }) => {
  const h = harness("fullscreen", undefined, true);
  const { running, ready } = runSwitchable(h);
  const click = (col: number, row: number) => {
    h.mouse(0, col, row);
    h.mouse(0, col, row, "m");
  };
  try {
    await ready;
    const tui = h.parent;
    assert.ok(tui instanceof TuiAltScreen);
    const rect = h.bounds();
    const mainRow = tui.getScreenLines().findIndex((line) => line.includes("main draft"));
    assert.ok(mainRow >= 0);
    const main = () => click(2, mainRow);
    const side = () => click(rect.col + 3, rect.row);
    const start = () => {
      h.terminal.input(`${ESC}[20`);
      h.terminal.input("0~");
    };
    main();
    assert.equal(tui.getFocusedComponent(), h.main);
    start();
    side();
    assert.equal(tui.getFocusedComponent(), h.host);
    h.terminal.input(key);
    await setImmediate();
    assert.equal(h.closes, 0, "an opener in Main also protects the side page");
    h.terminal.input(`${ESC}[201~`);

    start();
    main();
    assert.equal(tui.getFocusedComponent(), h.main);
    h.terminal.input(`${ESC}[201~`);
    side();
    assert.equal(tui.getFocusedComponent(), h.host);
    h.terminal.input(key);
    await setImmediate();
    assert.equal(h.closes, 1);
  } finally {
    h.dispose();
    await running;
  }
});

test("fullscreen clicks place the main cursor without changing BTW bounds", async () => {
  const h = harness("fullscreen", undefined, true);
  const tui = h.parent;
  assert.ok(tui instanceof TuiAltScreen);
  tui.setCopyOnSelect(false);
  const { running, ready, pager } = runSwitchable(h, { switchPane: "f6" });
  const click = (col: number, row: number) => {
    h.mouse(0, col, row);
    h.mouse(0, col, row, "m");
  };
  try {
    await ready;
    const page = await pager;
    const normal = h.bounds();
    const screen = tui.getScreenLines().map(stripVTControlCharacters);
    const mainRow = screen.findIndex((line) => line.includes("main draft"));
    const mainCol = screen[mainRow]?.indexOf("main draft");
    assert.ok(mainRow >= 0 && mainCol !== undefined && mainCol >= 0);
    const transcriptRow = screen.findIndex((line) => line.includes("Main conversation"));
    assert.ok(transcriptRow >= 0);
    click(1, transcriptRow);
    h.mouse(64, 1, transcriptRow);
    h.mouse(0, 0, transcriptRow);
    h.mouse(32, 5, transcriptRow);
    h.mouse(0, 5, transcriptRow, "m");
    assert.equal(tui.getFocusedComponent(), h.host);
    click(mainCol + 4, mainRow);
    h.terminal.input(`${ESC}[200~x${ESC}[201~`);
    h.terminal.input("q");
    assert.equal(tui.getFocusedComponent(), h.main);
    assert.equal(h.ctx.ui.getEditorText(), "mainxq draft");
    assert.equal(page.focused, false);
    assert.deepEqual(h.bounds(), normal);
    assert.ok(tui.getScreenLines().some((line) => stripVTControlCharacters(line).includes("aside")));
    const dialog = tui.showOverlay({ render: () => ["Dialog"], invalidate() {} }, { row: 12, col: 0, width: 8 });
    const titleCol = normal.col + 3;
    click(titleCol, normal.row);
    click(titleCol, normal.row + 3);
    h.terminal.input(F6);
    assert.equal(dialog.isFocused(), true);
    dialog.hide();
    const scroll = page.getPrimaryScrollView();
    const scrollTop = scroll.scrollTop;
    h.mouse(65, titleCol, normal.row + 3);
    assert.ok(scroll.scrollTop > scrollTop, "the wheel still scrolls the floating transcript");
    assert.ok(tui.getFocusedComponent() === h.main, "scrolling leaves focus alone");
    click(titleCol, normal.row);
    h.terminal.input("y");
    assert.equal(tui.getFocusedComponent(), h.host);
    assert.deepEqual(h.statusWrites, []);
    assert.deepEqual(h.bounds(), normal);
    assert.match(h.host.render(normal.width).map(stripVTControlCharacters).join("\n"), /asidey/);

    const clickButton = (icon: string) => {
      const { col, row, width } = h.bounds();
      const title = stripVTControlCharacters(h.host.render(width)[0] ?? "");
      const index = title.lastIndexOf(icon);
      assert.ok(index >= 0);
      click(col + visibleWidth(title.slice(0, index)), row);
    };
    h.terminal.input(F6);
    clickButton("−");
    const minimized = h.bounds();
    assert.equal(minimized.height, 1);
    assert.equal(tui.getFocusedComponent(), h.main);
    click(minimized.col + 3, minimized.row);
    assert.equal(tui.getFocusedComponent(), h.host);
    assert.deepEqual(h.bounds(), minimized);
    h.terminal.input(F6);
    clickButton("+");
    assert.equal(tui.getFocusedComponent(), h.main);
    assert.deepEqual(h.bounds(), normal);
  } finally {
    h.dispose();
    await running;
  }
});

test("an in-flight side answer finishes while the main editor has focus", async () => {
  const h = harness("regular", undefined, true);
  const answer = createAssistantMessageEventStream();
  const started = Promise.withResolvers<AbortSignal | undefined>();
  const streamSimple: ExtensionCommandContext["modelRegistry"]["streamSimple"] = (_model, _context, options) => {
    started.resolve(options?.signal);
    return answer;
  };
  Object.assign(h.ctx, { sessionManager: SessionManager.inMemory(), modelRegistry: { streamSimple } });
  const ready = Promise.withResolvers<void>();
  const model = { provider: "fixture", id: "side", reasoning: false } as Model<Api>;
  const running = runBtwFloating(
    h.ctx,
    (ctx) =>
      runBtwThread({
        initialQuestion: "Side question",
        selected: { model },
        thinkingLevel: "off",
        ctx,
      }),
    { switchPane: "f6" },
    ready.resolve,
  );
  try {
    const signal = await started.promise;
    await ready.promise;
    h.terminal.input(F6);
    h.terminal.input("x");
    assert.equal(h.ctx.ui.getEditorText(), "main draftx");
    assert.equal(signal?.aborted, false);
    const partial = response("**Preview**");
    partial.content.unshift({ type: "thinking", thinking: "Private reasoning" });
    answer.push({ type: "text_delta", contentIndex: 1, delta: "**Preview**", partial });
    const frame = () => stripVTControlCharacters(h.host.render(h.bounds().width).join("\n"));
    await vi.waitFor(() => assert.match(frame(), /Preview/));
    assert.doesNotMatch(frame(), /Private reasoning|\*\*Preview\*\*/);
    assert.equal(h.parent.getFocusedComponent(), h.main);
    answer.end(response("Completed side answer"));
    await setImmediate();
    assert.equal(h.parent.getFocusedComponent(), h.main);
    h.terminal.input(F6);
    await vi.waitFor(() => assert.match(frame(), /Completed side answer/));
    assert.doesNotMatch(frame(), /Preview/);
    assert.equal(h.closes, 0);
  } finally {
    h.dispose();
    answer.end(response("Cleanup"));
    await running;
  }
});

test("BTW does not intercept paste, repeat, key release, or a replacement editor", async () => {
  const h = harness("regular", undefined, true);
  const { running, ready } = runSwitchable(h, { switchPane: "f6" });
  try {
    await ready;
    const pressed = `${ESC}[17;1:1~`;
    const repeated = `${ESC}[17;1:2~`;
    const released = `${ESC}[17;1:3~`;
    h.terminal.input(repeated);
    h.terminal.input(released);
    assert.equal(h.parent.getFocusedComponent(), h.host);
    h.terminal.input(pressed);
    h.terminal.input(repeated);
    h.terminal.input(released);
    assert.equal(h.parent.getFocusedComponent(), h.main);
    const input = vi.spyOn(h.main, "handleInput");
    const chunks = [`${ESC}[200~`, F6, `${ESC}[201~`, `${ESC}[2`, "00~", F6, `${ESC}[201`, "~"];
    for (const chunk of chunks) h.terminal.input(chunk);
    assert.deepEqual(
      input.mock.calls.map(([data]) => data),
      chunks,
    );
    assert.equal(h.parent.getFocusedComponent(), h.main);
    h.terminal.input(F6);
    const replacement = new Editor(h.parent, editorTheme(theme));
    replacement.onSubmit = () => {};
    h.parent.removeChild(h.main);
    h.parent.addChild(replacement);
    h.terminal.input(F6);
    assert.equal(h.parent.getFocusedComponent(), h.host);
    h.parent.setFocus(replacement);
    h.terminal.input(F6);
    assert.equal(h.parent.getFocusedComponent(), replacement);
  } finally {
    h.dispose();
    await running;
  }
});

test("floating switch pane honors an override, skips native conflicts, and keeps the modal fallback", async () => {
  const scenarios = [
    { reserved: [], expected: F8, override: "f8" },
    { reserved: ["f6"], expected: undefined, override: "f6" },
    { reserved: [], expected: undefined, override: undefined },
  ] as const;
  for (const { reserved, expected, override } of scenarios) {
    const keys = new KeybindingsManager({ ...TUI_KEYBINDINGS, "app.test": { defaultKeys: [...reserved] } });
    const h = harness("regular", keys, true);
    const { running, pager, ready } = runSwitchable(h, override === undefined ? undefined : { switchPane: override });
    let didRelease = false;
    void ready.then(() => {
      didRelease = true;
    });
    try {
      await pager;
      await setImmediate();
      const title = stripVTControlCharacters(h.host.render(h.bounds().width)[0] ?? "");
      assert.match(title, /^╭╴ BTW[ ╶─□×]+╮$/u);
      assert.equal(didRelease, expected !== undefined);
      for (const key of [F6, F7, ...(expected === undefined ? [F8] : [])]) {
        h.terminal.input(key);
        assert.equal(h.parent.getFocusedComponent(), h.host);
      }
      if (expected) {
        h.terminal.input(expected);
        assert.equal(h.parent.getFocusedComponent(), h.main);
      }
    } finally {
      h.dispose();
      await running;
    }
  }
});

test("floating stays modal if the fullscreen overlay handle cannot hand focus back", async () => {
  const h = harness("fullscreen", undefined, true, false);
  const { running, ready, pager } = runSwitchable(h);
  let didRelease = false;
  void ready.then(() => {
    didRelease = true;
  });
  try {
    const page = await pager;
    await setImmediate();
    assert.equal(h.parent.getFocusedComponent(), h.host);
    assert.equal(page.focused, true);
    assert.equal(didRelease, false);
  } finally {
    h.dispose();
    await running;
  }
});

test("the native fullscreen TUI drags the title and resize grip, and the overlay fits a tiny terminal", async () => {
  const h = harness("fullscreen");
  const ready = Promise.withResolvers<void>();
  const running = runBtwFloating(h.ctx, async (ctx) =>
    ctx.ui.custom(() => {
      queueMicrotask(() => ready.resolve());
      return { render: () => ["側邊視窗"], invalidate() {} };
    }),
  );
  const mouse = (button: number, col: number, row: number, suffix = "M") =>
    h.terminal.input(`${ESC}[<${button};${col + 1};${row + 1}${suffix}`);
  try {
    await ready.promise;
    const start = h.bounds();
    mouse(0, start.col + 2, start.row);
    mouse(32, start.col + 7, start.row + 2);
    mouse(0, start.col + 7, start.row + 2, "m");
    const moved = h.bounds();
    assert.deepEqual(moved, { ...start, col: start.col + 5, row: start.row + 2 });
    const grip = { x: moved.col + moved.width - 2, y: moved.row + moved.height - 1 };
    mouse(0, grip.x, grip.y);
    mouse(32, grip.x - 4, grip.y - 3);
    mouse(0, grip.x - 4, grip.y - 3, "m");
    const resized = h.bounds();
    assert.deepEqual(resized, { ...moved, width: moved.width - 4, height: moved.height - 3 });
    mouse(0, resized.col, resized.row + 2);
    mouse(32, resized.col + 15, resized.row + 2);
    mouse(0, resized.col + 15, resized.row + 2, "m");
    const remembered = h.bounds();
    assert.deepEqual(remembered, { ...resized, col: resized.col + 15, width: resized.width - 15 });
    h.terminal.columns = 2;
    h.terminal.rows = 1;
    assert.deepEqual(h.bounds(), { col: 0, row: 0, width: 2, height: 1 });
    assert.ok(h.host.render(2).every((line) => visibleWidth(line) <= 2));
    assert.deepEqual(h.host.render(0), []);
    h.terminal.columns = 100;
    h.terminal.rows = 30;
    assert.deepEqual(h.bounds(), remembered);
    h.terminal.input(CTRL_C);
    assert.deepEqual(await running, { col: remembered.col, row: remembered.row });
  } finally {
    h.dispose();
    await running;
  }
});

test.for([
  { columns: 100, rows: 30, saved: { col: 20, row: 6 }, expected: { col: 20, row: 6, width: 70, height: 21 } },
  { columns: 100, rows: 30, saved: { col: 35, row: 6 }, expected: { col: 30, row: 6, width: 70, height: 21 } },
  { columns: 60, rows: 20, saved: { col: 35, row: 8 }, expected: { col: 18, row: 6, width: 42, height: 14 } },
])("restores $saved at the default size in a $columns×$rows terminal without saving again", async (geometry) => {
  const h = harness("regular");
  h.terminal.columns = geometry.columns;
  h.terminal.rows = geometry.rows;
  const ready = Promise.withResolvers<void>();
  const running = runBtwFloating(
    h.ctx,
    async (ctx) =>
      ctx.ui.custom(() => {
        queueMicrotask(() => ready.resolve());
        return { render: () => ["Side"], invalidate() {} };
      }),
    undefined,
    undefined,
    geometry.saved,
  );
  try {
    await ready.promise;
    assert.deepEqual(h.bounds(), geometry.expected);
    h.terminal.input(CTRL_C);
    assert.equal(await running, undefined);
  } finally {
    h.dispose();
    await running;
  }
});

test.for(["normal completion", "close button", "host disposal", "shutdown", "failure"] as const)(
  "floating keyboard move reports the position only on normal close: %s",
  async (end) => {
    const h = harness("fullscreen");
    const ready = Promise.withResolvers<() => void>();
    const failure = new Error("workspace failed");
    const running = runBtwFloating(
      h.ctx,
      async (ctx) => {
        await ctx.ui.custom<void>((_tui, _theme, _keys, done) => {
          queueMicrotask(() => ready.resolve(done));
          return { render: () => ["Side"], invalidate() {} };
        });
        if (end === "failure") throw failure;
      },
      { moveResizeWindow: "f10", minimizeWindow: "f4" },
    );
    try {
      const finish = await ready.promise;
      const centered = { col: 15, row: 4, width: 70, height: 21 };
      assert.deepEqual(h.bounds(), centered);
      h.terminal.input(F10);
      h.terminal.input(`${ESC}[C`);
      const moved = { ...centered, col: 16 };
      assert.deepEqual(h.bounds(), moved);
      h.terminal.input(F5);
      assert.equal(h.bounds().height, 30);
      h.terminal.input(F4);
      assert.equal(h.bounds().height, 1);
      if (end === "close button") {
        const bounds = h.bounds();
        const title = stripVTControlCharacters(h.host.render(bounds.width)[0] ?? "");
        const close = title.indexOf("×");
        assert.ok(close >= 0);
        h.mouse(0, bounds.col + close, bounds.row);
        h.mouse(0, bounds.col + close, bounds.row, "m");
      } else if (end === "host disposal") h.disposeHost();
      else if (end === "shutdown") h.controller.abort();
      else finish();

      if (end === "failure") await assert.rejects(running, failure);
      else {
        const shouldRemember = end === "normal completion" || end === "close button";
        assert.deepEqual(await running, shouldRemember ? { col: moved.col, row: moved.row } : undefined);
      }
    } finally {
      h.dispose();
      await running.catch(() => undefined);
    }
  },
);

test("BTW's title buttons keep the draft, scroll position, and owned overlay across size changes", async () => {
  const h = harness("fullscreen");
  const ready = Promise.withResolvers<BtwTranscriptPager>();
  let signal: AbortSignal | undefined;
  let disposals = 0;
  const running = runBtwFloating(h.ctx, async (ctx) => {
    signal = ctx.signal;
    await ctx.ui.custom<TranscriptPagerAction>((tui, theme, keys, done) => {
      const turns = Array.from({ length: 24 }, (_, index) => ({
        kind: "answered" as const,
        question: `Q${index}`,
        answer: `A${index}`,
        response: response(`A${index}`),
      }));
      const pager = new BtwTranscriptPager(tui, theme, turns, done, { keybindings: keys, initialQuestion: "draft" });
      const dispose = pager.dispose.bind(pager);
      pager.dispose = () => {
        disposals++;
        dispose();
      };
      queueMicrotask(() => ready.resolve(pager));
      return pager;
    });
  });
  const header = () => stripVTControlCharacters(h.host.render(h.bounds().width)[0] ?? "");
  const click = (icon: string) => {
    const { col, row } = h.bounds();
    const x = header().lastIndexOf(icon);
    assert.ok(x >= 0, `Expected ${icon} in the window title`);
    h.terminal.input(`${ESC}[<0;${col + x + 1};${row + 1}M`);
    h.terminal.input(`${ESC}[<0;${col + x + 1};${row + 1}m`);
  };
  try {
    const page = await ready.promise;
    const normal = h.bounds();
    assert.match(header(), / − {2}□ {2}× ╮$/u);
    h.terminal.input(`${ESC}[6~`);
    const scrollTop = page.getPrimaryScrollView().scrollTop;
    assert.ok(scrollTop > 0);
    assert.equal(page.focused, true);
    click("−");
    const minimized = { col: 18, row: 29, width: 64, height: 1 };
    assert.deepEqual(h.bounds(), minimized);
    assert.equal(h.host.render(64).length, 1);
    assert.doesNotMatch(header(), /draft|□/u);
    assert.equal(page.focused, false);
    assert.equal(h.parent.getFocusedComponent(), h.host);
    h.terminal.input("x");
    click("+");
    assert.deepEqual(h.bounds(), normal);
    assert.equal(page.focused, true);
    assert.equal(page.getPrimaryScrollView().scrollTop, scrollTop);
    const restored = stripVTControlCharacters(h.host.render(normal.width).join("\n"));
    assert.match(restored, /draft/);
    assert.doesNotMatch(restored, /draftx/);
    click("□");
    const maximized = { col: 0, row: 0, width: 100, height: 30 };
    assert.deepEqual(h.bounds(), maximized);
    assert.equal(page.focused, true);
    click("−");
    assert.deepEqual(h.bounds(), minimized);
    click("+");
    assert.deepEqual(h.bounds(), maximized);
    click("❐");
    assert.deepEqual(h.bounds(), normal);
    const sibling = h.parent.showOverlay(
      { render: () => ["Unrelated"], invalidate() {} },
      { col: 0, row: 0, width: 9 },
    );
    click("×");
    await running;
    assert.equal(sibling.isFocused(), true);
    sibling.hide();
    assert.equal(signal?.aborted, true);
    assert.deepEqual([h.opens, h.closes, disposals], [1, 1, 1]);
    assert.equal(h.ctx.ui.getEditorText(), "main draft");
  } finally {
    h.dispose();
    await running;
  }
});

test.for([
  { mode: "regular", submit: "f4", search: "f5" },
  { mode: "fullscreen", submit: "f5", search: "f4" },
] as const)(
  "floating BTW in $mode reserves a configured minimize key before choosing maximize",
  async ({ mode, submit, search }) => {
    const keys = new KeybindingsManager(TUI_KEYBINDINGS, {
      "tui.input.submit": submit,
      "tui.altScreen.search": search,
      "tui.select.cancel": "ctrl+g",
    });
    const h = harness(mode, keys);
    const ready = Promise.withResolvers<void>();
    const received: string[] = [];
    const running = runBtwFloating(
      h.ctx,
      async (ctx) =>
        ctx.ui.custom(() => {
          queueMicrotask(() => ready.resolve());
          return { render: () => [], invalidate() {}, handleInput: (input) => received.push(input) };
        }),
      { minimizeWindow: "f3" },
    );
    try {
      await ready.promise;
      const header = stripVTControlCharacters(h.host.render(h.bounds().width)[0] ?? "");
      assert.match(header, /^╭╴ BTW[ ╶─−□×]+╮$/u);
      const submitInput = submit === "f4" ? F4 : F5;
      h.terminal.input(submitInput);
      assert.deepEqual(received, [submitInput]);
      h.terminal.input(`${ESC}[12~`);
      assert.equal(h.bounds().height, 30);
      h.terminal.input(`${ESC}[13~`);
      assert.equal(h.bounds().height, 1);
      h.terminal.input("m");
      assert.deepEqual(received, [submitInput]);
      h.terminal.input(`${ESC}[13~`);
      assert.equal(h.bounds().height, 30);
      h.terminal.input(`${ESC}[12~`);
      assert.equal(h.bounds().height, 21);
      h.terminal.input(`${ESC}[13~`);
      h.terminal.input("\u0007");
      await running;
      assert.equal(h.closes, 1);
    } finally {
      h.dispose();
      await running;
    }
  },
);

test("floating BTW releases Main only after the first page is mounted", async () => {
  const h = harness("fullscreen", undefined, true);
  const page = Promise.withResolvers<FloatingPage>();
  const entered = Promise.withResolvers<void>();
  const ready = vi.fn();
  const running = runBtwFloating(
    h.ctx,
    async (ctx) =>
      ctx.ui.custom(() => {
        entered.resolve();
        return page.promise;
      }),
    undefined,
    ready,
  );
  try {
    await entered.promise;
    assert.equal(ready.mock.calls.length, 0);
    page.resolve({ render: () => ["First page"], invalidate() {} });
    await setImmediate();
    assert.equal(ready.mock.calls.length, 1);
    assert.equal(h.parent.getFocusedComponent(), h.host);
  } finally {
    h.dispose();
    await running;
  }
});

test("floating shutdown removes the focus listener and drains the workspace task", async () => {
  const h = harness("regular", undefined, true);
  const ready = Promise.withResolvers<void>();
  const cleaningUp = Promise.withResolvers<void>();
  const finishCleanup = Promise.withResolvers<void>();
  let settled = false;
  const running = runBtwFloating(
    h.ctx,
    async (ctx) => {
      try {
        await ctx.ui.custom(() => ({ render: () => ["Side"], invalidate() {} }));
      } finally {
        cleaningUp.resolve();
        await finishCleanup.promise;
      }
    },
    { switchPane: "f6" },
    ready.resolve,
  ).then(() => {
    settled = true;
  });
  try {
    await ready.promise;
    h.terminal.input(F6);
    assert.equal(h.parent.getFocusedComponent(), h.main);
    h.controller.abort();
    await cleaningUp.promise;
    await setImmediate();
    assert.equal(settled, false);
    assert.equal(h.parent.hasOverlay(), false);
    h.terminal.input(F6);
    assert.equal(h.parent.getFocusedComponent(), h.main);
  } finally {
    finishCleanup.resolve();
    h.dispose();
    await running;
  }
});

for (const stop of ["shutdown", "disposed"] as const) {
  test(`floating ${stop} closes once and disposes an asynchronously created page`, async () => {
    const h = harness("regular");
    const entered = Promise.withResolvers<AbortSignal>();
    const page = Promise.withResolvers<{ render(): string[]; invalidate(): void; dispose(): void }>();
    const disposed = Promise.withResolvers<void>();
    let disposals = 0;
    const running = runBtwFloating(h.ctx, async (ctx) =>
      ctx.ui.custom(() => {
        assert.ok(ctx.signal);
        entered.resolve(ctx.signal);
        return page.promise;
      }),
    );
    try {
      const signal = await entered.promise;
      if (stop === "shutdown") h.controller.abort();
      else h.disposeHost();
      await running;
      assert.equal(signal.aborted, true);
      assert.equal(h.closes, stop === "shutdown" ? 1 : 0);
      assert.equal(h.parent.hasOverlay(), false);
      page.resolve({
        render: () => [],
        invalidate() {},
        dispose: () => {
          disposals++;
          disposed.resolve();
        },
      });
      await disposed.promise;
      assert.equal(disposals, 1);
    } finally {
      h.dispose();
      await running;
    }
  });
}

for (const answering of [false, true]) {
  test(`floating BTW keeps the ${answering ? "steering" : "compose"} editor above the bottom hints`, () => {
    const h = harness("regular");
    const frame = new BtwFloatingFrame(h.parent, theme, getKeybindings(), () => {}, { moveResizeWindow: "f10" });
    const page = answering
      ? new BtwAnsweringView(frame.tui, theme, [], "Question", () => {}, undefined, {
          steering: { questions: ["next"], onSubmit: () => {} },
        })
      : new BtwTranscriptPager(
          frame.tui,
          theme,
          [{ kind: "answered", question: "Question", answer: "Answer", response: response("Answer") }],
          () => {},
        );
    try {
      frame.setPage(page);
      frame.focused = true;
      const render = () => frame.render(Number(frame.overlayOptions.width));
      for (const expectedHeight of [21, 23]) {
        const rows = render();
        const plain = rows.map(stripVTControlCharacters);
        assert.equal(rows.length, expectedHeight);
        assert.match(plain[2] ?? "", /Question/);
        assert.match(plain.at(-3) ?? "", /btw/);
        assert.match(plain.at(-2) ?? "", /ctrl\+c/i);
        assert.ok(rows[expectedHeight - 5]?.includes(CURSOR_MARKER));
        if (answering) assert.match(plain[expectedHeight - 7] ?? "", /Steering next: next/);
        if (expectedHeight === 21) {
          for (const key of [F10, `${ESC}[1;2B`, `${ESC}[1;2B`, ESC]) frame.handleInput(key);
        }
      }
      h.terminal.columns = 2;
      h.terminal.rows = 1;
      const rows = render();
      assert.equal(rows.length, 1);
      assert.ok(rows[0]?.includes(CURSOR_MARKER));
      assert.equal(visibleWidth(rows[0] ?? ""), 2);
    } finally {
      frame.setPage(undefined);
      page.dispose();
      h.dispose();
    }
  });
}

test.for([
  { blocked: ["shift+left"], ignored: `${ESC}[C`, resize: "D", move: "w", width: 71, moved: { col: 15, row: 3 } },
  { blocked: [], ignored: "d", resize: `${ESC}[1;2:2D`, move: `${ESC}[1;1:2D`, width: 69, moved: { col: 14, row: 4 } },
] as const)(
  "BTW adjusts with the reachable direction set when $blocked is reserved",
  ({ blocked, ignored, resize, move, width, moved }) => {
    const bindings = new KeybindingsManager(TUI_KEYBINDINGS, { "tui.select.confirm": [...blocked] });
    const h = harness("regular", bindings);
    try {
      const frame = new BtwFloatingFrame(h.parent, theme, bindings, () => {}, { moveResizeWindow: "f10" });
      const received: string[] = [];
      frame.setPage({ render: () => [], invalidate() {}, handleInput: (data) => received.push(data) });
      for (const key of [F10, `${ESC}[21;1:2~`, ignored, resize]) frame.handleInput(key);
      assert.equal(frame.overlayOptions.width, width);
      assert.equal(frame.movedPosition, undefined);
      frame.handleInput(move);
      assert.deepEqual(frame.movedPosition, moved);
      frame.handleInput(ESC);
      frame.handleInput("w");
      assert.deepEqual(received, ["w"]);
    } finally {
      h.dispose();
    }
  },
);

test("BTW leaves adjustment disabled when neither direction set is reachable", () => {
  const keys = new KeybindingsManager(TUI_KEYBINDINGS, { "tui.select.confirm": ["left", "w"] });
  const h = harness("regular", keys);
  try {
    const frame = new BtwFloatingFrame(h.parent, theme, keys, () => {}, { moveResizeWindow: "f10" });
    const received: string[] = [];
    frame.setPage({ render: () => [], invalidate() {}, handleInput: (data) => received.push(data) });
    for (const key of [F10, "s", `${ESC}[C`]) frame.handleInput(key);
    assert.deepEqual(received, [F10, "s", `${ESC}[C`]);
    assert.equal(frame.movedPosition, undefined);
  } finally {
    h.dispose();
  }
});

test("floating geometry has no implicit move or minimize keys", () => {
  const h = harness("regular");
  try {
    const frame = new BtwFloatingFrame(h.parent, theme, getKeybindings(), () => {});
    const passed: string[] = [];
    frame.setPage({ render: () => [], invalidate() {}, handleInput: (data) => passed.push(data) });
    const formerKeys = [F4, `${ESC}[20~`, F10, F11, `${ESC}[24~`, `${ESC}[C`];
    const bounds = { ...frame.overlayOptions };
    for (const key of formerKeys) frame.handleInput(key);
    assert.deepEqual(passed, formerKeys);
    assert.deepEqual({ ...frame.overlayOptions }, bounds);
    frame.handleInput(F5);
    assert.equal(frame.overlayOptions.maxHeight, h.terminal.rows);
  } finally {
    h.dispose();
  }
});

test("floating geometry shortcuts do not consume pasted input", () => {
  const h = harness("regular");
  try {
    const frame = new BtwFloatingFrame(h.parent, theme, getKeybindings(), () => assert.fail("pasted hard cancel"), {
      moveResizeWindow: "f10",
      minimizeWindow: "f4",
    });
    const passed: string[] = [];
    frame.setPage({ render: () => [], invalidate() {}, handleInput: (data) => passed.push(data) });
    const paste = [
      `${ESC}[200~`,
      F10,
      F4,
      F5,
      CTRL_C,
      `${ESC}[201~`,
      `${ESC}[20`,
      "0~",
      F10,
      CTRL_C,
      `${ESC}[201`,
      "~",
    ];
    for (const part of paste) frame.handleInput(part);
    assert.deepEqual(passed, paste);
    assert.equal(frame.overlayOptions.maxHeight, 21);
    for (const key of [F10, `${ESC}[20`, "0~", `${ESC}[C`, ESC, `${ESC}[201`, "~"]) frame.handleInput(key);
    assert.equal(frame.movedPosition, undefined);
    frame.handleInput(`${ESC}[C`);
    assert.deepEqual(frame.movedPosition, { col: 16, row: 4 });
  } finally {
    h.dispose();
  }
});
