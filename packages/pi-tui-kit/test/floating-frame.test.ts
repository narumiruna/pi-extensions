import assert from "node:assert/strict";
import {
  CURSOR_MARKER,
  matchesKey,
  TuiAltScreen,
  TuiMainScreen,
  type TuiMouseEvent,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { type TestContext, test } from "vitest";
import { FloatingFrame, floatingFocusStyles, matchFloatingAdjustment } from "../src/floating-frame.js";
import { FullscreenTerminal } from "../src/testing/fullscreen-harness.js";
import { rendererTheme } from "./fixtures/renderer-theme.js";

test("floating focus styles read the current theme and focus on every render", () => {
  const theme = rendererTheme("dark");
  theme.bold = (text) => `\x1b[1m${text}\x1b[22m`;
  theme.fg = (role, text) => `\x1b[${role === "accent" ? 36 : role === "border" ? 37 : 35}m${text}\x1b[39m`;
  const frame: FloatingFrame = new FloatingFrame({
    getTerminalSize: () => ({ columns: 32, rows: 12 }),
    initialBounds: () => ({ col: 0, row: 0, width: 28, height: 8 }),
    minSize: { columns: 24, rows: 5 },
    requestRender() {},
    ...floatingFocusStyles(theme, () => frame.focused),
    title: () => " README.md",
    controls: { close() {} },
    body: { render: () => [], invalidate() {} },
  });
  const header = () => {
    const line = frame.render(frame.bounds.width)[0];
    assert.equal(visibleWidth(line), frame.bounds.width);
    return line;
  };
  frame.focused = true;
  const focused = header();
  assert.ok(focused.includes(theme.fg("accent", "╭╴") + theme.fg("muted", theme.bold(" README.md"))));
  frame.focused = false;
  assert.ok(header().includes(theme.fg("border", "╭╴") + theme.fg("muted", " README.md")));
  frame.focused = true;
  frame.toggleMinimized();
  assert.ok(header().includes(theme.fg("accent", "╶")));
  frame.toggleMinimized();
  assert.equal(header(), focused);
  const light = rendererTheme("light");
  theme.fg = light.fg.bind(light);
  frame.invalidate();
  assert.ok(header().includes(light.fg("accent", "╭╴") + light.fg("muted", theme.bold(" README.md"))));
});

const WASD = ["a", "d", "w", "s"] as const;

test.for([
  { arrow: "D", letter: "a", dx: -1, dy: 0 },
  { arrow: "C", letter: "d", dx: 1, dy: 0 },
  { arrow: "A", letter: "w", dx: 0, dy: -1 },
  { arrow: "B", letter: "s", dx: 0, dy: 1 },
])("floating adjustments move and resize by ($dx, $dy) with only the selected keys", ({ arrow, letter, dx, dy }) => {
  const move = { kind: "move", dx, dy };
  const resize = { kind: "resize", dx, dy };
  assert.deepEqual(matchFloatingAdjustment(`\x1b[${arrow}`, matchesKey), move);
  assert.deepEqual(matchFloatingAdjustment(`\x1b[1;2${arrow}`, matchesKey), resize);
  assert.deepEqual(matchFloatingAdjustment(letter, matchesKey, WASD), move);
  assert.deepEqual(matchFloatingAdjustment(letter.toUpperCase(), matchesKey, WASD), resize);
  assert.equal(matchFloatingAdjustment(letter, matchesKey), undefined);
  assert.equal(matchFloatingAdjustment(`\x1b[1;2${arrow}`, matchesKey, WASD), undefined);
});

test("floating adjustment uses the caller's matcher and checks Shift before the plain key in each direction", () => {
  const match = (data: string, key: string) => data === "custom" && ["left", "shift+left", "right"].includes(key);
  assert.deepEqual(matchFloatingAdjustment("custom", match), { kind: "resize", dx: -1, dy: 0 });
  assert.equal(matchFloatingAdjustment("\x1b[D", match), undefined);
  assert.equal(matchFloatingAdjustment("?", matchesKey), undefined);
});

for (const Renderer of [TuiMainScreen, TuiAltScreen]) {
  test(`${Renderer.name}: passive and capturing frames share native focus and restore only owned input`, () => {
    const terminal = new FullscreenTerminal();
    const tui = new Renderer(terminal);
    const received: string[] = [];
    const main = {
      render: () => ["Main editor"],
      invalidate() {},
      handleInput: (key: string) => received.push(`main:${key}`),
    };
    const dialog = { ...main, handleInput: (key: string) => received.push(`dialog:${key}`) };
    tui.addChild(main);
    tui.setFocus(main);
    tui.start();
    try {
      const focus: boolean[] = [];
      const make = (nonCapturing: boolean, prefix: string) =>
        new FloatingFrame({
          getTerminalSize: () => terminal,
          initialBounds: () => ({ col: 4, row: 2, width: 23, height: 8 }),
          minSize: { columns: 20, rows: 6 },
          requestRender: () => tui.requestRender(),
          styleTitle: (s) => s,
          styleBorder: (s) => s,
          title: () => ` ${prefix} `,
          overlay: { nonCapturing },
          body: {
            render: () => [prefix],
            invalidate() {},
            setFocused: (value) => focus.push(value),
            handleInput: (key) => received.push(`${prefix}:${key}`),
          },
        });
      const passive = make(true, "passive");
      const preview = tui.showOverlay(passive, passive.overlayOptions);
      tui.renderNow();
      const initial = preview.getBounds();
      assert.deepEqual(initial, { col: 4, row: 2, width: 23, height: 8 });
      terminal.input("a");
      passive.move(8, 3);
      passive.resize(2, 1);
      tui.renderNow();
      assert.deepEqual(preview.getBounds(), { col: 12, row: 5, width: 25, height: 9 });
      const previous = tui.getFocusedComponent();
      preview.focus();
      terminal.input("b");
      preview.unfocus({ target: previous });
      terminal.input("c");
      preview.setHidden(true);
      const other = tui.showOverlay(dialog);
      terminal.input("d");
      preview.hide();
      assert.equal(other.isFocused(), true);
      other.hide();
      const modal = make(false, "modal");
      const interaction = tui.showOverlay(modal, modal.overlayOptions);
      terminal.input("e");
      interaction.hide();
      terminal.input("f");
      assert.deepEqual(received, ["main:a", "passive:b", "main:c", "dialog:d", "modal:e", "main:f"]);
      assert.deepEqual(focus, [true, false, true, false]);
    } finally {
      tui.stop();
    }
  });
}

test.each([{ capture: true }, { handled: true }, { focus: true }])(
  "native fullscreen delivers body drag and release outside the frame after a %j press",
  (claim) => {
    const terminal = new FullscreenTerminal();
    const tui = new TuiAltScreen(terminal);
    const events: [string, number, number][] = [];
    const frame = new FloatingFrame({
      getTerminalSize: () => terminal,
      initialBounds: () => ({ col: 4, row: 2, width: 23, height: 8 }),
      minSize: { columns: 20, rows: 6 },
      requestRender: () => tui.requestRender(),
      styleTitle: (s) => s,
      styleBorder: (s) => s,
      title: () => " Mouse ",
      body: {
        render: () => [],
        invalidate() {},
        handleMouse: (event) => {
          events.push([event.type, event.x, event.y]);
          if (event.type === "press") return claim;
        },
      },
    });
    tui.start();
    try {
      const handle = tui.showOverlay(frame, frame.overlayOptions);
      tui.renderNow();
      const mouse = (code: number, x: number, y: number, suffix = "M") =>
        terminal.input(`\x1b[<${code};${x + 1};${y + 1}${suffix}`);
      mouse(0, 6, 4);
      mouse(32, 35, 6);
      mouse(0, 40, 11, "m");
      assert.deepEqual(events, [
        ["press", 1, 1],
        ["drag", 30, 3],
        ["release", 35, 8],
      ]);
      mouse(0, 4, 8, "m");
      assert.equal(events.length, 3);
      handle.hide();
    } finally {
      tui.stop();
    }
  },
);

test.for([
  { name: "top", x: 1, y: 0, horizontal: 0, vertical: -1 },
  { name: "top after a wide title", x: 13, y: 0, horizontal: 0, vertical: -1 },
  { name: "bottom", x: 13, y: 9, horizontal: 0, vertical: 1 },
  { name: "left", x: 0, y: 5, horizontal: -1, vertical: 0 },
  { name: "right", x: 25, y: 5, horizontal: 1, vertical: 0 },
  { name: "top left", x: 0, y: 0, horizontal: -1, vertical: -1 },
  { name: "top right", x: 25, y: 0, horizontal: 1, vertical: -1 },
  { name: "bottom left", x: 0, y: 9, horizontal: -1, vertical: 1 },
  { name: "bottom right", x: 25, y: 9, horizontal: 1, vertical: 1 },
  { name: "bottom edge next to the right corner", x: 24, y: 9, horizontal: 1, vertical: 1 },
])("native fullscreen resizes from $name and keeps the opposite edges fixed", (edge, t) => {
  const terminal = new FullscreenTerminal();
  const tui = new TuiAltScreen(terminal);
  const editor = { render: () => ["Main editor"], invalidate() {} };
  const initial = { col: 12, row: 8, width: 26, height: 10 };
  const events: string[] = [];
  const frame = new FloatingFrame({
    getTerminalSize: () => terminal,
    initialBounds: () => initial,
    minSize: { columns: 18, rows: 6 },
    requestRender: () => tui.requestRender(),
    styleBorder: (s) => s,
    styleTitle: (s) => s,
    title: () => " 視窗 ",
    overlay: { nonCapturing: true },
    body: {
      render: () => [],
      invalidate() {},
      handleMouse: ({ type }) => {
        events.push(type);
        return { handled: true };
      },
    },
  });
  tui.addChild(editor);
  tui.setFocus(editor);
  tui.start();
  const handle = tui.showOverlay(frame, frame.overlayOptions);
  t.onTestFinished(() => {
    handle.hide();
    tui.stop();
  });
  tui.renderNow();
  const x = initial.col + edge.x;
  const y = initial.row + edge.y;
  const mouse = (code: number, dx: number, dy: number, release = false) => {
    terminal.input(`\x1b[<${code};${x + dx + 1};${y + dy + 1}${release ? "m" : "M"}`);
    tui.renderNow();
  };
  const { horizontal, vertical } = edge;
  mouse(0, 0, 0);
  assert.deepEqual(handle.getBounds(), initial);
  mouse(32, -30 * horizontal || 2, -12 * vertical || 2);
  assert.deepEqual(handle.getBounds(), {
    col: horizontal < 0 ? 20 : 12,
    row: vertical < 0 ? 12 : 8,
    width: horizontal ? 18 : 26,
    height: vertical ? 6 : 10,
  });
  mouse(32, horizontal < 0 ? -x : terminal.columns - 1 - x, vertical < 0 ? -y : terminal.rows - 1 - y);
  assert.deepEqual(handle.getBounds(), {
    col: horizontal < 0 ? 0 : 12,
    row: vertical < 0 ? 0 : 8,
    width: horizontal < 0 ? 38 : horizontal > 0 ? 68 : 26,
    height: vertical < 0 ? 18 : vertical > 0 ? 16 : 10,
  });
  mouse(0, 3 * horizontal || 2, 2 * vertical || 2, true);
  assert.deepEqual(handle.getBounds(), {
    col: horizontal < 0 ? 9 : 12,
    row: vertical < 0 ? 6 : 8,
    width: horizontal ? 29 : 26,
    height: vertical ? 12 : 10,
  });
  assert.deepEqual(events, []);
  assert.equal(tui.getFocusedComponent(), editor);
});

test("floating frame reports bounded viewports, preserves cursor cells, and does not move a focused editor on drag", () => {
  const size = { columns: 100, rows: 30 };
  let invalidations = 0;
  let renders = 0;
  const bodyEvents: TuiMouseEvent[] = [];
  const frame = new FloatingFrame({
    getTerminalSize: () => size,
    initialBounds: ({ columns, rows }) => ({ col: columns, row: rows, width: 26, height: 11 }),
    minSize: { columns: 19, rows: 7 },
    requestRender: () => renders++,
    styleBorder: (value) => value,
    styleTitle: (value) => value,
    title: () => " draft ",
    body: {
      invalidate: () => invalidations++,
      render: () => [`${CURSOR_MARKER}草稿`],
      handleMouse: (event) => {
        bodyEvents.push(event);
        return { handled: true };
      },
    },
  });
  frame.invalidate();
  frame.invalidate();
  assert.equal(invalidations, 2);
  assert.deepEqual(frame.bounds, { col: 74, row: 19, width: 26, height: 11 });
  frame.move(-8, -5);
  const mouse = (type: TuiMouseEvent["type"], x: number, y: number) =>
    frame.handleMouse({
      type,
      button: "left",
      x,
      y,
      screenX: frame.bounds.col + x,
      screenY: frame.bounds.row + y,
      width: 26,
      height: 11,
      shift: false,
      alt: false,
      ctrl: false,
    });
  assert.deepEqual(mouse("press", 25, 10), { capture: true });
  assert.deepEqual(mouse("release", 28, 12), { handled: true });
  assert.deepEqual(frame.bounds, { col: 66, row: 14, width: 29, height: 13 });
  assert.equal(renders, 2);
  assert.deepEqual(mouse("wheel", 2, 2), { handled: true });
  assert.equal(bodyEvents[0]?.x, 1);
  assert.equal(bodyEvents[0]?.y, 1);
  const clean = frame.render(frame.bounds.width);
  assert.equal(clean.length, 13);
  assert.ok(clean[1]?.includes(CURSOR_MARKER));
  assert.ok(clean.every((line) => visibleWidth(line) === 29));
  Object.assign(size, { columns: 2, rows: 1 });
  assert.deepEqual(frame.viewport, { columns: 2, rows: 1 });
  assert.deepEqual(frame.bounds, { col: 0, row: 0, width: 2, height: 1 });
  assert.equal(visibleWidth(frame.render(2)[0] ?? ""), 2);
  Object.assign(size, { columns: 0, rows: 0 });
  assert.deepEqual(frame.render(0), []);
  Object.assign(size, { columns: 100, rows: 30 });
  assert.deepEqual(frame.bounds, { col: 66, row: 14, width: 29, height: 13 });
});

test("floating scrollbars follow overflowing document rows and capture drags independently of resize", () => {
  let total = 6;
  let offset = 0;
  let trackRows = 0;
  const inputs: string[] = [];
  const frame = new FloatingFrame({
    getTerminalSize: () => ({ columns: 60, rows: 24 }),
    initialBounds: () => ({ col: 4, row: 3, width: 20, height: 10 }),
    minSize: { columns: 10, rows: 5 },
    requestRender() {},
    styleBorder: (text) => text,
    styleTitle: (text) => text,
    styleScrollbarTrack: (text) => `\x1b[34m${text}\x1b[39m`,
    styleScrollbarThumb: (text) => `\x1b[35m${text}\x1b[39m`,
    title: () => "Review",
    controls: { close() {} },
    body: {
      invalidate() {},
      render({ rows, columns }) {
        trackRows = rows - 2;
        return Array<string>(rows).fill("x".repeat(columns));
      },
      scrollMetrics: () => ({ trackRow: 1, trackRows, offset, total, viewport: trackRows }),
      scrollTo(value) {
        offset = value;
      },
      handleInput: (data) => inputs.push(data),
    },
  });
  const render = () => frame.render(frame.bounds.width);
  const markers = () =>
    render()
      .map((line) => {
        assert.equal(visibleWidth(line), frame.bounds.width);
        if (line.endsWith("\x1b[34m│\x1b[39m│")) return "│";
        if (line.endsWith("\x1b[35m┃\x1b[39m│")) return "┃";
        if (line.endsWith("\x1b[35m█\x1b[39m│")) return "█";
        return ".";
      })
      .join("");
  assert.equal(render()[2], `│${"x".repeat(18)}│`);
  assert.equal(markers(), "..........");
  total = 30;
  assert.equal(markers(), "..┃┃││││..");
  offset = 24;
  assert.equal(markers(), "..││││┃┃..");
  frame.resize(0, 4);
  offset = 20;
  assert.equal(markers(), "..│││││││┃┃┃..");
  const bounds = frame.bounds;
  const mouse = (type: TuiMouseEvent["type"], x: number, y: number) =>
    frame.handleMouse({
      type,
      button: "left",
      x,
      y,
      screenX: bounds.col + x,
      screenY: bounds.row + y,
      width: bounds.width,
      height: bounds.height,
      shift: false,
      alt: false,
      ctrl: false,
    });
  assert.deepEqual(mouse("press", 18, 6), { capture: true });
  assert.equal(offset, 9);
  assert.equal(markers(), "..│││███││││..");
  mouse("drag", 19, -4);
  assert.equal(offset, 0);
  mouse("drag", 25, 20);
  assert.equal(offset, 20);
  mouse("release", 25, 20);
  assert.equal(markers(), "..│││││││┃┃┃..");
  assert.deepEqual(frame.bounds, bounds);
  mouse("press", 19, 6);
  mouse("drag", 18, 6);
  mouse("release", 17, 6);
  assert.equal(frame.bounds.width, 18);
  assert.equal(offset, 20);
  frame.handleInput("\x1b[6~");
  assert.deepEqual(inputs, ["\x1b[6~"]);
  frame.toggleMinimized();
  assert.equal(markers(), ".");
});

function nativeScrollbar(t: TestContext, offset: number, trackRows = 12) {
  const terminal = new FullscreenTerminal();
  const tui = new TuiAltScreen(terminal);
  const bounds = { col: 4, row: 3, width: 20, height: trackRows + 2 };
  const bodyMouse: TuiMouseEvent["type"][] = [];
  const frame = new FloatingFrame({
    getTerminalSize: () => terminal,
    initialBounds: () => bounds,
    minSize: { columns: 10, rows: 3 },
    requestRender: () => tui.requestRender(),
    styleBorder: (text) => text,
    styleTitle: (text) => text,
    title: () => "Review",
    body: {
      render: () => [],
      invalidate() {},
      scrollMetrics: () => ({ trackRow: 0, trackRows, offset, total: 1000, viewport: trackRows }),
      scrollTo(value) {
        offset = value;
      },
      handleMouse(event) {
        bodyMouse.push(event.type);
        return { handled: true };
      },
    },
  });
  tui.start();
  const handle = tui.showOverlay(frame, frame.overlayOptions);
  t.onTestFinished(() => {
    handle.hide();
    tui.stop();
  });
  tui.renderNow();
  return {
    bodyMouse,
    mouse(type: "press" | "drag" | "release", row: number, dx = 0) {
      const x = bounds.col + bounds.width - 1 + dx;
      const y = bounds.row + 2 + row;
      terminal.input(`\x1b[<${type === "drag" ? 32 : 0};${x};${y}${type === "release" ? "m" : "M"}`);
      tui.renderNow();
      return offset;
    },
  };
}

test("native fullscreen consumes thumb and track clicks but delivers the next body click", (t) => {
  const { mouse, bodyMouse } = nativeScrollbar(t, 30);
  mouse("press", 0);
  assert.equal(mouse("release", 0), 30);
  mouse("press", 6);
  assert.equal(mouse("release", 6), 494);
  assert.deepEqual(bodyMouse, []);
  mouse("press", 6, -1);
  mouse("release", 6, -1);
  assert.deepEqual(bodyMouse, ["press", "release", "click"]);
});

test.for([
  { trackRows: 12, next: 129 },
  { trackRows: 1, next: 31 },
])("a $trackRows-row scrollbar anchors the drag to the grabbed document offset", ({ trackRows, next }, t) => {
  const { mouse, bodyMouse } = nativeScrollbar(t, 30, trackRows);
  mouse("press", 0);
  assert.equal(mouse("drag", 0, -2), 30);
  assert.equal(mouse("drag", 1, -2), next);
  assert.equal(mouse("drag", 0, -2), 30);
  assert.equal(mouse("release", 0, -2), 30);
  assert.deepEqual(bodyMouse, []);
});

test.for([464, 524])("a thumb grabbed at offset %i reaches both ends of the track", (offset, t) => {
  const { mouse } = nativeScrollbar(t, offset);
  mouse("press", 6);
  assert.equal(mouse("drag", 1), 0);
  assert.equal(mouse("drag", 11), 988);
  assert.equal(mouse("drag", 6), offset);
  mouse("release", 6);
});

test("active scrollbar drag cancels on mid-drag resize or geometry change", () => {
  const size = { columns: 60, rows: 24 };
  let total = 30;
  let offset = 0;
  let trackRows = 0;
  let scrollCalls = 0;
  let renderRequests = 0;
  const bodyMouse: TuiMouseEvent["type"][] = [];
  const frame = new FloatingFrame({
    getTerminalSize: () => size,
    initialBounds: () => ({ col: 4, row: 3, width: 20, height: 12 }),
    minSize: { columns: 10, rows: 5 },
    requestRender: () => renderRequests++,
    styleBorder: (text) => text,
    styleTitle: (text) => text,
    styleScrollbarTrack: (text) => `\x1b[34m${text}\x1b[39m`,
    styleScrollbarThumb: (text) => `\x1b[35m${text}\x1b[39m`,
    title: () => "Review",
    body: {
      invalidate() {},
      render({ rows, columns }) {
        trackRows = rows - 2;
        return Array<string>(rows).fill("x".repeat(columns));
      },
      scrollMetrics: () => ({ trackRow: 1, trackRows, offset, total, viewport: trackRows }),
      scrollTo(value) {
        scrollCalls++;
        offset = value;
      },
      handleMouse(event) {
        bodyMouse.push(event.type);
        return { handled: true };
      },
    },
  });
  const render = () => frame.render(frame.bounds.width);
  const markers = () =>
    render()
      .map((line) => {
        assert.equal(visibleWidth(line), frame.bounds.width);
        if (line.endsWith("\x1b[34m│\x1b[39m│")) return "│";
        if (line.endsWith("\x1b[35m┃\x1b[39m│")) return "┃";
        if (line.endsWith("\x1b[35m█\x1b[39m│")) return "█";
        return ".";
      })
      .join("");
  const mouse = (type: TuiMouseEvent["type"], x: number, y: number, rect = frame.bounds) =>
    frame.handleMouse({
      type,
      button: "left",
      x,
      y,
      screenX: rect.col + x,
      screenY: rect.row + y,
      width: rect.width,
      height: rect.height,
      shift: false,
      alt: false,
      ctrl: false,
    });

  // 1. Programmatic resize mid-drag cancels the drag and ignores follow-up drag/release.
  assert.ok(markers().includes("┃"));
  const beforeResize = frame.bounds;
  assert.deepEqual(mouse("press", beforeResize.width - 2, 2, beforeResize), { capture: true });
  assert.ok(markers().includes("█"));
  frame.resize(0, -3);
  assert.ok(!markers().includes("█"));
  assert.ok(markers().includes("┃"));
  const callsBeforeDrag = scrollCalls;
  const offsetBeforeDrag = offset;
  assert.deepEqual(mouse("drag", 5, 10, beforeResize), { handled: true });
  assert.deepEqual(mouse("release", 5, 10, beforeResize), { handled: true });
  assert.equal(scrollCalls, callsBeforeDrag);
  assert.equal(offset, offsetBeforeDrag);
  assert.deepEqual(bodyMouse, []);

  // 2. A fresh drag on the resized scrollbar uses the updated geometry.
  const resized = frame.bounds;
  assert.deepEqual(mouse("press", resized.width - 2, 2, resized), { capture: true });
  assert.ok(markers().includes("█"));
  assert.deepEqual(mouse("drag", resized.width - 2, 20, resized), { handled: true });
  assert.equal(offset, total - trackRows);

  // 3. Terminal resize mid-drag before render cancels on the next drag event.
  const preTerminalResize = frame.bounds;
  const callsBeforeTerminalResize = scrollCalls;
  const requestsBefore = renderRequests;
  size.rows = 7;
  assert.deepEqual(mouse("drag", preTerminalResize.width - 2, 0, preTerminalResize), { handled: true });
  assert.equal(scrollCalls, callsBeforeTerminalResize);
  assert.equal(offset, total - trackRows);
  assert.ok(renderRequests > requestsBefore);
  assert.ok(!markers().includes("█"));
  assert.deepEqual(mouse("release", preTerminalResize.width - 2, 0, preTerminalResize), { handled: true });
  assert.deepEqual(bodyMouse, []);

  // 4. Content shrinking below overflow mid-drag cancels the active drag on render.
  size.rows = 24;
  offset = 0;
  assert.ok(markers().includes("┃"));
  const restored = frame.bounds;
  assert.deepEqual(mouse("press", restored.width - 2, 2, restored), { capture: true });
  assert.ok(markers().includes("█"));
  total = 2;
  assert.equal(markers(), ".".repeat(restored.height));
  const callsAfterShrink = scrollCalls;
  assert.deepEqual(mouse("drag", restored.width - 2, 10, restored), { handled: true });
  assert.deepEqual(mouse("release", restored.width - 2, 10, restored), { handled: true });
  assert.equal(scrollCalls, callsAfterShrink);
  assert.deepEqual(bodyMouse, []);
});
