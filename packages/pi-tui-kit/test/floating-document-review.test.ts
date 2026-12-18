import { setImmediate as nextTurn } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { type Component, CURSOR_MARKER, type KeyId, type OverlayHandle, visibleWidth } from "@earendil-works/pi-tui";
import { expect, type TestContext, test, vi } from "vitest";
import { runDocumentReview } from "../src/document-review.js";
import { createRendererHost, deferred } from "./fixtures/renderer-host.js";
import { rendererTheme } from "./fixtures/renderer-theme.js";
import { createShowcaseOverlay } from "./fixtures/showcase-overlay.js";

const DOCUMENT = {
  presentation: "floating",
  title: "Review\x1b[2J changed settings",
  lines: ["Local → Remote"],
  content: [
    "@@ -1,40 +1,40 @@",
    "-old value",
    "+new value",
    ...Array.from({ length: 38 }, (_, i) => `  row-${i} 界 é  `),
  ].join("\n"),
  format: { kind: "diff" },
  viewportSize: "adaptive",
  enableSearch: true,
} as const;

function fixture(
  t: TestContext,
  mode: "regular" | "fullscreen",
  options: Parameters<typeof createRendererHost>[2] = {},
) {
  const theme = rendererTheme();
  const fg = theme.fg.bind(theme);
  theme.fg = (role, text) => (role === "accent" ? `\x1b[36m${text}\x1b[39m` : fg(role, text));
  theme.bold = (text) => `\x1b[1m${text}\x1b[22m`;
  const host = createRendererHost(mode, theme, { width: 80, rows: 24, ...options });
  const overlay = createShowcaseOverlay(host, theme);
  const ctx = host.ctx as ExtensionCommandContext;
  ctx.ui.custom = overlay.custom;
  t.onTestFinished(() => {
    overlay.stop();
    host.stop();
  });
  const { editor, frame, notifications, resize, scroll, send, waitForOpen } = host;
  return {
    ctx,
    editor,
    frame,
    host: host.host,
    notifications,
    overlay,
    resize,
    scroll,
    send,
    theme,
    waitForOpen,
    get component() {
      return host.component;
    },
  };
}

function bounds(handle: OverlayHandle) {
  const value = handle.getBounds();
  if (!value) throw new Error("Review overlay did not render");
  return value;
}

const plain = (rows: readonly string[]) => stripVTControlCharacters(rows.join("\n"));

test("built document-review subpath opens and closes the public floating presentation", async (t) => {
  const { runDocumentReview: review } = await import("@narumitw/pi-tui-kit/document-review");
  const f = fixture(t, "regular");
  const running = review(f.ctx, DOCUMENT);
  const { component, handle } = await Promise.race([
    f.overlay.opened,
    running.then((result) => {
      throw new Error(`Review ended before publishing its overlay: ${result.kind}`);
    }),
  ]);
  expect(plain(component.render(bounds(handle).width))).toContain("+new value");
  f.send("\x1b");
  await expect(running).resolves.toEqual({ kind: "cancelled", reason: "back" });
  expect(f.overlay.completions).toBe(1);
});

for (const mode of ["regular", "fullscreen"] as const) {
  test(`${mode} mounts a bounded shared diff, handles remapped search and Back, and restores other input`, async (t) => {
    const f = fixture(t, mode, {
      bindings: {
        "tui.select.cancel": "q",
        "tui.select.down": "j",
        "tui.select.up": "k",
        "tui.altScreen.searchClose": "x",
        "tui.altScreen.searchNext": ["ctrl+c", "n"],
        "tui.altScreen.lineDown": "j",
      },
    });
    const underlyingInput = vi.fn();
    const underneath = f.host.showOverlay({ render: () => ["Other"], invalidate() {}, handleInput: underlyingInput });
    t.onTestFinished(() => underneath.hide());
    const running = runDocumentReview(f.ctx, DOCUMENT);
    const { component, handle } = await f.overlay.opened;
    const frame = () => component.render(bounds(handle).width);
    expect(bounds(handle)).toEqual({ col: 4, row: 2, width: 72, height: 19 });
    expect(plain(frame())).toContain("Local → Remote");
    expect(plain(frame())).toContain("-old value");
    expect(plain(frame())).toContain("+new value");
    expect(plain(frame())).toContain("  row-0 界 é  ");
    expect(plain(frame())).toMatch(
      mode === "regular" ? /^╭╴ Review .*changed settings ╶─+╮/u : /^╭╴ Review .*changed settings ╶─+ − {2}□ {2}× ╮/u,
    );
    expect(frame().join("\n")).not.toContain("\x1b[2J");
    expect(frame().join("\n")).not.toContain(CURSOR_MARKER);
    expect(plain(frame())).toContain("q back");
    expect(handle.isFocused()).toBe(true);
    f.send("\r");
    expect(f.overlay.completions).toBe(0);

    const transcriptOffset = f.scroll.scrollTop;
    f.send("j");
    expect(plain(frame())).not.toContain("@@ -1,40 +1,40 @@");
    f.send("k");
    expect(plain(frame())).toContain("@@ -1,40 +1,40 @@");
    expect(f.scroll.scrollTop).toBe(transcriptOffset);
    f.send(" ");
    f.send("\x1b[200~row-3\x1b[201~");
    const search = frame().join("\n");
    expect(search).toContain(CURSOR_MARKER);
    expect(plain(frame())).toContain("1/9");
    expect(plain(frame())).toContain("n next");
    expect(plain(frame())).not.toMatch(/ctrl\+c[\s/]+(?:n\s+)?next/u);
    f.send("n");
    expect(plain(frame())).toContain("2/9");
    const above = f.host.showOverlay({ render: () => ["Above"], invalidate() {} });
    try {
      expect(frame().join("\n")).not.toContain(CURSOR_MARKER);
    } finally {
      above.hide();
    }
    expect(frame().join("\n")).toContain(CURSOR_MARKER);

    const light = rendererTheme("light");
    const fg = vi.fn(light.fg.bind(light));
    f.theme.fg = fg;
    f.host.invalidate();
    expect(frame().join("\n")).toContain(light.fg("accent", "│"));
    expect(fg).toHaveBeenCalledWith("accent", "│");
    expect(fg).toHaveBeenCalledWith("toolDiffContext", expect.any(String));
    for (const [width, height] of [
      [32, 12],
      [23, 4],
      [3, 3],
      [1, 1],
      [80, 24],
    ] as const) {
      f.resize(width, height);
      const box = bounds(handle);
      expect(box.width + box.col).toBeLessThanOrEqual(width);
      expect(box.height + box.row).toBeLessThanOrEqual(height);
      expect(frame().length).toBeLessThanOrEqual(box.height);
      expect(frame().every((line) => visibleWidth(line) <= box.width)).toBe(true);
    }
    for (const width of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(component.render(width)).toEqual([]);
    expect(plain(frame())).toMatch(/Find: > row-3.* [1-9]\/9/u);
    expect(frame().join("\n")).toContain(CURSOR_MARKER);
    f.send("x");
    expect(frame().join("\n")).not.toContain(CURSOR_MARKER);
    f.send("q");
    await expect(running).resolves.toEqual({ kind: "cancelled", reason: "back" });
    expect(f.overlay.completions).toBe(1);
    expect(underneath.isFocused()).toBe(true);
    f.send("!");
    expect(underlyingInput).toHaveBeenCalledExactlyOnceWith("!");
    expect(f.editor.getValue()).toBe("main draft");
  });
}

test("native fullscreen mouse moves and resizes the same review, preserving focused search until Ctrl+C", async (t) => {
  const f = fixture(t, "fullscreen", { kitty: true, bindings: { "tui.altScreen.searchClose": "ctrl+c" } });
  f.send("\x1b[102;6u");
  const nativeSearch = f.host.getFocusedComponent();
  expect(nativeSearch).not.toBe(f.editor);
  const running = runDocumentReview(f.ctx, DOCUMENT);
  const { component, handle } = await f.overlay.opened;
  const initial = bounds(handle);
  const drag = (x: number, y: number, dx: number, dy: number) => {
    f.send(`\x1b[<0;${x + 1};${y + 1}M`);
    f.send(`\x1b[<32;${x + dx + 1};${y + dy + 1}M`);
    f.send(`\x1b[<0;${x + dx + 1};${y + dy + 1}m`);
  };
  drag(initial.col + 4, initial.row, 2, 1);
  const moved = bounds(handle);
  expect(moved).toEqual({ ...initial, col: initial.col + 2, row: initial.row + 1 });
  f.send("\x1b[32u");
  f.send("row-33");
  drag(moved.col + moved.width - 2, moved.row + moved.height - 1, -8, -3);
  const resized = bounds(handle);
  expect(resized).toEqual({ ...moved, width: moved.width - 8, height: moved.height - 3 });
  const search = component.render(resized.width).join("\n");
  expect(search).toContain(CURSOR_MARKER);
  expect(search).toContain("1/1");
  expect(plain([search])).not.toContain("ctrl+c close search");
  f.resize(2, 2);
  f.send("\x1b[99;5:3u");
  expect(f.overlay.completions).toBe(0);
  f.send("\x1b[99;5u");
  await expect(running).resolves.toEqual({ kind: "cancelled", reason: "close" });
  expect(f.overlay.mounts).toBe(1);
  expect(f.host.getFocusedComponent()).toBe(nativeSearch);
  f.send("\x1b[99;5u");
  expect(f.host.getFocusedComponent()).toBe(f.editor);
});

function windowMouse(f: ReturnType<typeof fixture>, component: Component, handle: OverlayHandle) {
  const click = (col: number, row: number) => {
    f.send(`\x1b[<0;${col + 1};${row + 1}M`);
    f.send(`\x1b[<0;${col + 1};${row + 1}m`);
  };
  const control = (label: string) => {
    const rect = bounds(handle);
    const index = plain(component.render(rect.width)).split("\n")[0].indexOf(label);
    expect(index).toBeGreaterThan(0);
    click(rect.col + index, rect.row);
  };
  return { click, control };
}

test("fullscreen controls preserve search and bounds, and clicks transfer focus without moving the window", async (t) => {
  const f = fixture(t, "fullscreen");
  const { host, theme } = f;
  if (!("getScreenLines" in host)) throw new Error("Expected fullscreen");
  const running = runDocumentReview(f.ctx, { ...DOCUMENT, title: "README.md" });
  const { component, handle } = await f.overlay.opened;
  const initial = bounds(handle);
  const expectFocusStyle = (focused: boolean) => {
    const header = host.getScreenLines()[initial.row];
    expect(header).toContain(theme.fg(focused ? "accent" : "border", "╭╴"));
    expect(header).toContain(theme.fg("muted", focused ? theme.bold(" README.md") : " README.md"));
  };
  expectFocusStyle(true);
  const { click, control } = windowMouse(f, component, handle);
  f.send(" ");
  f.send("row-33");
  click(4, 23);
  expect(f.host.getFocusedComponent()).toBe(f.editor);
  expectFocusStyle(false);
  f.send("X");
  expect(f.editor.getValue()).toContain("X");
  expect(bounds(handle)).toEqual(initial);
  click(initial.col + 2, initial.row + 5);
  expect(handle.isFocused()).toBe(true);
  expectFocusStyle(true);
  control("□");
  expect(bounds(handle)).toEqual({ col: 0, row: 0, width: 80, height: 24 });
  control("−");
  expect(bounds(handle).height).toBe(1);
  expect(f.host.getFocusedComponent()).toBe(f.editor);
  control("+");
  expect(handle.isFocused()).toBe(true);
  expect(bounds(handle).height).toBe(24);
  control("❐");
  expect(bounds(handle)).toEqual(initial);
  control("−");
  f.send("\x1b[17~");
  expect(f.host.getFocusedComponent()).toBe(f.editor);
  expect(bounds(handle).height).toBe(1);
  control("+");
  expect(bounds(handle)).toEqual(initial);
  expect(plain(component.render(initial.width))).toContain("row-33");
  expect(plain(component.render(initial.width))).toContain("1/1");
  control("×");
  await expect(running).resolves.toEqual({ kind: "cancelled", reason: "close" });
  expect(f.overlay.mounts).toBe(1);
  expect(f.host.getFocusedComponent()).toBe(f.editor);
});

test.for(["regular", "fullscreen"] as const)(
  "an opt-in key switches between the editor and %s review without stealing unrelated input",
  async (mode, t) => {
    const f = fixture(t, mode);
    const running = runDocumentReview(f.ctx, { ...DOCUMENT, focusShortcut: "f6" });
    const { component, handle } = await f.overlay.opened;
    const f6 = "\x1b[17~";
    const header = () => component.render(bounds(handle).width)[0];
    const focusedHeader = header();
    expect(plain([focusedHeader])).toContain("f6 focus");
    f.send("\x1b[200~");
    f.send(f6);
    f.send("\x1b[201~");
    expect(handle.isFocused()).toBe(true);
    f.send(f6);
    expect(header()).not.toBe(focusedHeader);
    f.send("Z");
    expect(f.editor.getValue()).toBe("main draftZ");
    const other = f.host.showOverlay({ render: () => ["Other"], invalidate() {} });
    f.send(f6);
    expect(other.isFocused()).toBe(true);
    other.hide();
    expect(f.host.getFocusedComponent()).toBe(f.editor);
    f.send(f6);
    expect(handle.isFocused()).toBe(true);
    expect(header()).toBe(focusedHeader);
    f.send("\x1b");
    await running;
    f.send(f6);
    expect(f.host.getFocusedComponent()).toBe(f.editor);
    expect(f.editor.getValue()).toBe("main draftZ");
  },
);

test.for(["regular", "fullscreen"] as const)(
  "fragmented and adjacent pastes do not switch %s focus or dispatch review commands",
  async (mode, t) => {
    const f = fixture(t, mode);
    const running = runDocumentReview(f.ctx, { ...DOCUMENT, focusShortcut: "f6" });
    const { component, handle } = await f.overlay.opened;
    const key = "\x1b[17~";
    for (const data of [
      "\x1b[200~value\x1b[201~",
      "\x1b[20",
      "0~",
      key,
      "\x1b[201~\x1b[200~",
      key,
      "\x03",
      "\x1b[201",
      "~",
    ]) {
      f.send(data);
      expect(handle.isFocused()).toBe(true);
    }
    f.send(" ");
    for (const part of ["r\x1b[20", "0~ow", "\x1b[201~\x1b[200~-", "\x1b[20", "1~3"]) f.send(part);
    expect(plain(component.render(bounds(handle).width))).toMatch(/Find: > row-3.*1\/9/u);
    f.send("\x1b");
    expect(handle.isFocused()).toBe(true);
    f.send(key);
    expect(f.host.getFocusedComponent()).toBe(f.editor);
    const input = vi.spyOn(f.editor, "handleInput");
    const chunks = ["\x1b[200~", "draft", key, "\x1b[20", "1~"];
    for (const chunk of chunks) f.send(chunk);
    expect(input.mock.calls.map(([data]) => data)).toEqual(chunks);
    f.send(key);
    expect(handle.isFocused()).toBe(true);
    f.send("\x03");
    await expect(running).resolves.toEqual({ kind: "cancelled", reason: "close" });
  },
);

test.for([
  { key: "\x1b", reason: "back", focusShortcut: undefined },
  { key: "\x03", reason: "close", focusShortcut: "f6" },
] as const)("review tracks paste across editor focus before $reason", async ({ key, reason, focusShortcut }, t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, { ...DOCUMENT, focusShortcut });
  const { component, handle } = await f.overlay.opened;
  const { click } = windowMouse(f, component, handle);
  const rect = bounds(handle);
  click(4, 23);
  expect(f.host.getFocusedComponent()).toBe(f.editor);
  f.send("\x1b[20");
  f.send("0~");
  click(rect.col + 2, rect.row + 5);
  f.send(key);
  expect(handle.isFocused()).toBe(true);
  f.send("\x1b[201~");

  f.send("\x1b[20");
  f.send("0~");
  click(4, 23);
  expect(f.host.getFocusedComponent()).toBe(f.editor);
  f.send("\x1b[201~");
  click(rect.col + 2, rect.row + 5);
  expect(handle.isFocused()).toBe(true);
  f.send(key);
  expect(f.overlay.completions).toBe(1);
  await expect(running).resolves.toEqual({ kind: "cancelled", reason });
});

test.for(["editor", "search"] as const)("search drops interrupted pastes that start in %s", async (from, t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, DOCUMENT);
  const { component, handle } = await f.overlay.opened;
  const { click } = windowMouse(f, component, handle);
  const rect = bounds(handle);
  const focusSearch = () => click(rect.col + 2, rect.row + 5);
  const rendered = () => plain(component.render(rect.width));
  f.send(" ");
  f.send("row-");
  if (from === "editor") click(4, 23);
  f.send("\x1b[20");
  f.send("0~not part of the query");
  if (from === "editor") {
    focusSearch();
    f.send("\x03");
    expect(f.overlay.completions).toBe(0);
  } else click(4, 23);
  f.send("\x1b[201~");
  if (from === "search") focusSearch();
  f.send("3");
  expect(rendered()).toMatch(/Find: > row-3.*1\/9/u);
  f.send("\x1b");
  expect(rendered()).not.toContain("Find:");
  f.send("\x03");
  await expect(running).resolves.toEqual({ kind: "cancelled", reason: "close" });
});

test.for(["editor", "search"] as const)(
  "switching away from %s mid-paste leaves the editor usable",
  async (from, t) => {
    const f = fixture(t, "fullscreen");
    const running = runDocumentReview(f.ctx, { ...DOCUMENT, focusShortcut: "f6" });
    const { component, handle } = await f.overlay.opened;
    const { click } = windowMouse(f, component, handle);
    const rect = bounds(handle);
    const switchFocus = () => f.send("\x1b[17~");
    f.send(" ");
    if (from === "editor") switchFocus();
    f.send("\x1b[200~");
    if (from === "editor") click(rect.col + 2, rect.row + 5);
    else click(70, 23);
    expect(handle.isFocused()).toBe(from === "editor");
    f.send("\x15");
    f.send("\x1b[201~");
    expect(f.editor.getValue()).toBe("main draft");
    if (from === "editor") switchFocus();
    expect(f.host.getFocusedComponent()).toBe(f.editor);
    f.send("z");
    expect(f.editor.getValue()).toBe("main draftz");
    switchFocus();
    f.send("\x03");
    await expect(running).resolves.toEqual({ kind: "cancelled", reason: "close" });
    f.send("q");
    expect(f.editor.getValue()).toBe("main draftzq");
  },
);

test("an interrupted editor paste finishes a split terminator without leaking marker bytes", async (t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, { ...DOCUMENT, focusShortcut: "f6" });
  const { component, handle } = await f.overlay.opened;
  const { click } = windowMouse(f, component, handle);
  const rect = bounds(handle);
  f.send("\x1b[17~");
  f.send("\x1b[20");
  f.send("0~kept\x1b[20");
  click(rect.col + 2, rect.row + 5);
  f.send("1~");
  f.send("\x1b[17~");
  f.send("!");
  expect(f.editor.getValue()).toBe("main draftkept!");
  f.send("\x1b[17~");
  f.send("\x03");
  await running;
});

test.for([
  { split: "none", before: "", after: ["tail\x1b[201~\x1b[200~3\x1b[201~"] },
  { split: "start", before: "", after: ["tail\x1b[201~\x1b[20", "0~3\x1b[201~"] },
  { split: "end", before: "", after: ["tail\x1b[201", "~\x1b[200~3\x1b[201~"] },
  { split: "end across focus", before: "\x1b[201", after: ["~\x1b[200~3\x1b[201~"] },
])("search keeps the next paste after an interrupted editor paste (split: $split)", async ({ before, after }, t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, DOCUMENT);
  const { component, handle } = await f.overlay.opened;
  const { click } = windowMouse(f, component, handle);
  const rect = bounds(handle);
  f.send(" ");
  f.send("row-");
  click(70, 23);
  f.send(`\x1b[200~kept${before}`);
  click(rect.col + 2, rect.row + 5);
  for (const chunk of after) f.send(chunk);
  expect(plain(component.render(rect.width))).toMatch(/Find: > row-3.*1\/9/u);
  expect(f.editor.getValue()).toBe("main draftkept");
  f.send("\x03");
  await expect(running).resolves.toEqual({ kind: "cancelled", reason: "close" });
});

test("the editor accepts a fresh paste adjacent to an interrupted search paste", async (t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, DOCUMENT);
  const { component, handle } = await f.overlay.opened;
  const { click } = windowMouse(f, component, handle);
  const rect = bounds(handle);
  f.send(" ");
  f.send("\x1b[200~private");
  click(70, 23);
  f.send("tail\x1b[201~\x1b[200~new\x1b[201~");
  expect(f.editor.getValue()).toBe("main draftnew");
  click(rect.col + 2, rect.row + 5);
  f.send("\x03");
  await running;
});

test("aborting mid-paste does not block focus or Escape in the next review", async (t) => {
  const f = fixture(t, "fullscreen");
  const owner = new AbortController();
  const options = { ...DOCUMENT, focusShortcut: "f6" } as const;
  const first = runDocumentReview(f.ctx, { ...options, signal: owner.signal });
  await f.overlay.opened;
  f.send("\x1b[200~");
  owner.abort();
  await expect(first).resolves.toEqual({ kind: "stale" });
  const second = runDocumentReview(f.ctx, options);
  await vi.waitFor(() => expect(f.overlay.mounts).toBe(2));
  f.send("\x1b[17~");
  expect(f.host.getFocusedComponent()).toBe(f.editor);
  f.send("\x1b[17~");
  f.send("\x1b");
  await expect(second).resolves.toEqual({ kind: "cancelled", reason: "back" });
});

test.for(["regular", "fullscreen"] as const)("no default focus shortcut in %s mode", async (mode, t) => {
  const f = fixture(t, mode);
  const running = runDocumentReview(f.ctx, DOCUMENT);
  const { component, handle } = await f.overlay.opened;
  expect(plain(component.render(bounds(handle).width))).not.toMatch(/f6|focus/iu);
  f.send("\x1b[17~");
  expect(handle.isFocused()).toBe(true);
  f.send("\x1b");
  await running;
});

test("a review restores its size before switching to Main and expands when switching back", async (t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, { ...DOCUMENT, focusShortcut: "f6" });
  const { component, handle } = await f.overlay.opened;
  const initial = bounds(handle);
  const { control } = windowMouse(f, component, handle);
  control("□");
  expect(bounds(handle).height).toBe(24);
  f.send("\x1b[17~");
  expect(f.host.getFocusedComponent()).toBe(f.editor);
  expect(bounds(handle)).toEqual(initial);
  f.send("\x1b[17~");
  control("−");
  expect(bounds(handle).height).toBe(1);
  expect(f.host.getFocusedComponent()).toBe(f.editor);
  f.send("\x1b[17~");
  expect(handle.isFocused()).toBe(true);
  expect(bounds(handle)).toEqual(initial);
  f.send("\x1b");
  await running;
});

test("a remapped cancel key takes precedence over F6 focus", async (t) => {
  const f = fixture(t, "fullscreen", { bindings: { "tui.select.cancel": "f6" } });
  const running = runDocumentReview(f.ctx, { ...DOCUMENT, focusShortcut: "f6" });
  const { component, handle } = await f.overlay.opened;
  expect(plain(component.render(bounds(handle).width))).not.toContain("f6 focus");
  f.send("\x1b[17~");
  await expect(running).resolves.toEqual({ kind: "cancelled", reason: "back" });
});

test("a host-owned Space key is not advertised as document search", async (t) => {
  const f = fixture(t, "fullscreen", { bindings: { "tui.altScreen.search": "space" } });
  const running = runDocumentReview(f.ctx, DOCUMENT);
  const { component, handle } = await f.overlay.opened;
  const frame = () => plain(component.render(bounds(handle).width));
  expect(frame()).not.toContain("space search");
  f.send(" ");
  expect(frame()).not.toContain("Find:");
  expect(handle.isFocused()).toBe(false);
  f.send(" ");
  expect(handle.isFocused()).toBe(true);
  f.send("\x03");
  await expect(running).resolves.toEqual({ kind: "cancelled", reason: "close" });
});

test.for([
  { mode: "regular", width: 23, rows: 20, key: "\x03", kitty: false },
  { mode: "fullscreen", width: 80, rows: 4, key: "\x1b[99;5u", kitty: true },
] as const)("$mode falls back inline at $width x $rows and retains hard cancel", async (size, t) => {
  const f = fixture(t, size.mode, {
    ...size,
    bindings: { "tui.select.cancel": "q", "tui.altScreen.pageDown": "ctrl+c" },
  });
  const running = runDocumentReview(f.ctx, DOCUMENT);
  await f.waitForOpen();
  const lines = f.frame();
  expect(lines.length).toBeLessThanOrEqual(size.rows);
  expect(lines.every((line) => visibleWidth(line) <= size.width)).toBe(true);
  expect(plain(lines)).not.toContain("╭");
  expect(f.overlay.mounts).toBe(0);
  expect(f.host.getFocusedComponent()).toBe(f.component);
  f.send(size.key);
  await expect(running).resolves.toEqual({ kind: "cancelled", reason: "close" });
  expect(f.host.getFocusedComponent()).toBe(f.editor);
});

test.for([
  { width: 80, rows: 24, kitty: false, binding: "ctrl+c" },
  { width: 23, rows: 4, kitty: true, binding: "Ctrl+C" },
])(
  "fullscreen refuses both paths when native search owns Ctrl+C at $width x $rows",
  async ({ binding, ...size }, t) => {
    const f = fixture(t, "fullscreen", { ...size, bindings: { "tui.altScreen.search": binding as KeyId } });
    const reported = vi.fn();
    const result = await runDocumentReview(f.ctx, { ...DOCUMENT, onError: reported });
    expect(result).toEqual({ kind: "error", error: expect.any(Error) });
    if (result.kind !== "error") throw new Error("Expected a typed error");
    expect(String(result.error)).toContain("native fullscreen search owns Ctrl+C");
    expect(reported).toHaveBeenCalledExactlyOnceWith(f.ctx, result.error);
    expect(f.overlay.mounts).toBe(0);
    expect(f.host.getFocusedComponent()).toBe(f.editor);
  },
);

test.for(["abort", "dispose"] as const)(
  "%s drains an accepted copy without touching a newer overlay",
  async (end, t) => {
    const f = fixture(t, "regular");
    const owner = new AbortController();
    const copy = deferred<void>();
    let signal: AbortSignal | undefined;
    const running = runDocumentReview(f.ctx, {
      ...DOCUMENT,
      signal: owner.signal,
      copy: {
        label: "Copy",
        onCopy: (value) => {
          signal = value.signal;
          return copy.promise;
        },
      },
    });
    const { component, handle } = await f.overlay.opened;
    for (const chunk of ["\x1b[20", "0~", "\x18", "\x1b[20", "1~"]) f.send(chunk);
    expect(signal).toBeUndefined();
    f.send("\x18");
    expect(signal?.aborted).toBe(false);
    const other = f.host.showOverlay({ render: () => ["Unrelated"], invalidate() {} });
    t.onTestFinished(() => other.hide());
    if (end === "abort") owner.abort();
    else f.overlay.disposeFromHost();
    f.overlay.disposeFromHost();
    component.dispose?.();
    owner.abort();
    expect(signal?.aborted).toBe(true);
    expect(handle.getBounds()).toBeUndefined();
    expect(other.isFocused()).toBe(true);
    const settled = vi.fn();
    void running.then(settled);
    await nextTurn();
    expect(settled).not.toHaveBeenCalled();
    copy.resolve();
    await expect(running).resolves.toEqual({ kind: "stale" });
    expect(f.overlay.completions).toBe(end === "abort" ? 1 : 0);
    expect(other.isFocused()).toBe(true);
    expect(f.notifications).toEqual([]);
  },
);

test("abort after the factory but before native mount does not publish an overlay", async (t) => {
  const f = fixture(t, "fullscreen");
  const owner = new AbortController();
  f.ctx.ui.custom = (factory, options) =>
    f.overlay.custom((...args) => {
      const created = factory(...args);
      owner.abort();
      return created;
    }, options);
  await expect(runDocumentReview(f.ctx, { ...DOCUMENT, signal: owner.signal })).resolves.toEqual({ kind: "stale" });
  expect(f.overlay.mounts).toBe(0);
  expect(f.overlay.completions).toBe(1);
  expect(f.host.getFocusedComponent()).toBe(f.editor);
});

test("a stale owner does not mount an inline fallback", async (t) => {
  const f = fixture(t, "regular", { width: 23 });
  let current = true;
  let calls = 0;
  f.ctx.ui.custom = async (factory, options) => {
    calls++;
    const result = await f.overlay.custom(factory, options);
    current = false;
    return result;
  };
  await expect(runDocumentReview(f.ctx, { ...DOCUMENT, isCurrent: () => current })).resolves.toEqual({ kind: "stale" });
  expect(calls).toBe(1);
  expect(f.overlay.mounts).toBe(0);
  expect(f.host.getFocusedComponent()).toBe(f.editor);
});

test("an overlay mount failure returns the original error without closing another overlay", async (t) => {
  const f = fixture(t, "regular");
  const failure = new Error("Mount failed");
  const report = vi.fn();
  const other = f.host.showOverlay({ render: () => ["Unrelated"], invalidate() {} });
  t.onTestFinished(() => other.hide());
  f.ctx.ui.custom = (factory, options) =>
    f.overlay.custom(async (...args) => {
      await factory(...args);
      throw failure;
    }, options);
  await expect(runDocumentReview(f.ctx, { ...DOCUMENT, onError: report })).resolves.toEqual({
    kind: "error",
    error: failure,
  });
  expect(report).toHaveBeenCalledExactlyOnceWith(f.ctx, failure);
  expect(f.overlay.mounts).toBe(0);
  expect(other.isFocused()).toBe(true);
});

test.for([true, false])("floating confirmation revalidates the owner (current=%s)", async (active, t) => {
  const f = fixture(t, "regular", { bindings: { "tui.select.confirm": "y" } });
  let current = true;
  const running = runDocumentReview(f.ctx, {
    ...DOCUMENT,
    confirmation: { label: "Review complete" },
    isCurrent: () => current,
  });
  await f.overlay.opened;
  current = active;
  f.send("y");
  await expect(running).resolves.toEqual({ kind: active ? "confirmed" : "stale" });
  expect(f.host.hasOverlay()).toBe(false);
});

test("fullscreen floating reviews keep the line range while paging and dragging the themed scrollbar", async (t) => {
  const f = fixture(t, "fullscreen");
  const fg = vi.spyOn(f.theme, "fg");
  const running = runDocumentReview(f.ctx, DOCUMENT);
  const { component, handle } = await f.overlay.opened;
  const { col, row, width } = bounds(handle);
  const render = () => component.render(width);
  const initial = render();
  expect(fg).toHaveBeenCalledWith("scrollbarTrack", "│");
  expect(fg).toHaveBeenCalledWith("scrollbarThumb", "┃");
  expect(plain(initial)).toMatch(/\b1-\d+\/41\b/u);
  f.send("\x1b[6~");
  const paged = render();
  expect(plain(paged)).not.toContain("@@ -1,40 +1,40 @@");
  const thumb = paged.findIndex((line) => line.includes("┃"));
  const first = initial.findIndex((line) => line.includes("┃"));
  expect(first).toBeGreaterThan(0);
  expect(thumb).toBeGreaterThan(first);
  const x = col + width - 1;
  f.send(`\x1b[<0;${x};${row + thumb + 1}M`);
  expect(plain(render())).toContain("█");
  f.send(`\x1b[<32;${x};${row + first + 1}M`);
  f.send(`\x1b[<0;${x};${row + first + 1}m`);
  expect(plain(render())).toBe(plain(initial));
  f.send("\x1b");
  await running;
});

test("a short floating review has no scrollbar", async (t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, { ...DOCUMENT, content: "+short" });
  const { component, handle } = await f.overlay.opened;
  const text = plain(component.render(bounds(handle).width));
  expect(text).toContain("+short");
  expect(text).not.toMatch(/[┃█]/u);
  f.send("\x1b");
  await running;
});

test("overflowing floating reviews reserve the scrollbar column before wrapping full-width final characters", async (t) => {
  const innerWidth = 70;
  const fullAscii = `+${"a".repeat(innerWidth - 2)}Z`;
  const fullWide = `+${"b".repeat(innerWidth - 3)}界`;

  const overflowingHost = fixture(t, "fullscreen");
  const overflowing = runDocumentReview(overflowingHost.ctx, {
    ...DOCUMENT,
    content: [fullAscii, fullWide, ...Array.from({ length: 30 }, (_, i) => `  line-${i}`)].join("\n"),
  });
  const firstOverlay = await overflowingHost.overlay.opened;
  const firstRect = bounds(firstOverlay.handle);
  expect(firstRect.width).toBe(innerWidth + 2);
  const overflowingLines = firstOverlay.component.render(firstRect.width);
  expect(overflowingLines.every((line) => visibleWidth(line) === firstRect.width)).toBe(true);
  const overflowingPlain = overflowingLines.map((line) => stripVTControlCharacters(line));
  expect(overflowingPlain.join("\n")).toContain("┃");
  expect(overflowingPlain).toContain(`│+${"a".repeat(innerWidth - 2)}┃│`);
  expect(overflowingPlain).toContain(`│Z${" ".repeat(innerWidth - 2)}┃│`);
  expect(overflowingPlain).toContain(`│+${"b".repeat(innerWidth - 3)} ┃│`);
  expect(overflowingPlain).toContain(`│界${" ".repeat(innerWidth - 3)}││`);
  overflowingHost.send("\x1b");
  await overflowing;

  const shortHost = fixture(t, "fullscreen");
  const shortRunning = runDocumentReview(shortHost.ctx, {
    ...DOCUMENT,
    content: [fullAscii, fullWide].join("\n"),
  });
  const shortOverlay = await shortHost.overlay.opened;
  const shortRect = bounds(shortOverlay.handle);
  const shortLines = shortOverlay.component.render(shortRect.width);
  const shortPlain = shortLines.map((line) => stripVTControlCharacters(line));
  expect(shortPlain.join("\n")).not.toMatch(/[┃█]/u);
  expect(shortPlain).toContain(`│${fullAscii}│`);
  expect(shortPlain).toContain(`│${fullWide}│`);
  shortHost.send("\x1b");
  await shortRunning;

  // Boundary case: exact viewport height at full width must retain full width and omit the scrollbar,
  // even though wrapping at innerWidth - 1 would overflow by one line.
  const exactFitRows = shortRect.height - 2 - 3; // interior minus header, separator, and hint
  const fitHost = fixture(t, "fullscreen");
  const exactFit = runDocumentReview(fitHost.ctx, {
    ...DOCUMENT,
    content: [fullAscii, ...Array.from({ length: exactFitRows - 1 }, (_, i) => `  fit-${i}`)].join("\n"),
  });
  const fitOverlay = await fitHost.overlay.opened;
  const fitLines = fitOverlay.component.render(bounds(fitOverlay.handle).width);
  const fitPlain = fitLines.map((line) => stripVTControlCharacters(line));
  expect(fitPlain.join("\n")).not.toMatch(/[┃█]/u);
  expect(fitPlain).toContain(`│${fullAscii}│`);
  fitHost.send("\x1b");
  await exactFit;
});

test("fullscreen floating reviews cancel an active scrollbar drag on mid-drag resize", async (t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, DOCUMENT);
  const { component, handle } = await f.overlay.opened;
  const render = () => component.render(bounds(handle).width);
  const initial = render();
  const initialRect = bounds(handle);
  const thumbRow = initial.findIndex((line) => line.includes("┃"));
  expect(thumbRow).toBeGreaterThan(0);
  const x = initialRect.col + initialRect.width - 1;
  f.send(`\x1b[<0;${x};${initialRect.row + thumbRow + 1}M`);
  expect(plain(render())).toContain("█");

  f.resize(60, 18);
  const resizedRect = bounds(handle);
  expect(resizedRect).not.toEqual(initialRect);
  const afterResize = plain(render());
  expect(afterResize).not.toContain("█");
  expect(afterResize).toContain("┃");

  f.send(`\x1b[<32;${x};${initialRect.row + initialRect.height}M`);
  f.send(`\x1b[<0;${x};${initialRect.row + initialRect.height}m`);
  expect(plain(render())).toBe(afterResize);

  // A new drag on the resized scrollbar works with the updated bounds.
  const resizedLines = render();
  const resizedThumb = resizedLines.findIndex((line) => line.includes("┃"));
  expect(resizedThumb).toBeGreaterThan(0);
  const nextX = resizedRect.col + resizedRect.width - 1;
  f.send(`\x1b[<0;${nextX};${resizedRect.row + resizedThumb + 1}M`);
  expect(plain(render())).toContain("█");
  f.send(`\x1b[<32;${nextX};${resizedRect.row + resizedRect.height}M`);
  f.send(`\x1b[<0;${nextX};${resizedRect.row + resizedRect.height}m`);
  const scrolled = plain(render());
  expect(scrolled).not.toContain("█");
  expect(scrolled).toContain("row-37");
  f.send("\x1b");
  await running;
});

test("a one-row thumb drag stays under the pointer after rounding and release", async (t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, {
    title: "Review",
    presentation: "floating",
    viewportSize: 5,
    content: Array.from({ length: 10 }, (_, n) => `line ${n}`).join("\n"),
  });
  const { component, handle } = await f.overlay.opened;
  const { col, row, width } = bounds(handle);
  const x = col + width - 1;
  const bar = () =>
    component
      .render(width)
      .slice(1, 6)
      .map((line) => stripVTControlCharacters(line).at(-2))
      .join("");
  f.send("\x1b[B");
  expect(bar()).toBe("┃┃┃││");
  f.send(`\x1b[<0;${x};${row + 2}M`);
  f.send(`\x1b[<32;${x};${row + 3}M`);
  expect(bar()).toBe("│███│");
  f.send(`\x1b[<0;${x};${row + 3}m`);
  expect(bar()).toBe("│┃┃┃│");
  const before = plain(component.render(width));
  windowMouse(f, component, handle).click(x - 1, row + 2);
  expect(plain(component.render(width))).toBe(before);
  f.send("\x1b");
  await running;
});

test("a two-row scrollbar supports track clicks and dragging back to the first row", async (t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, { ...DOCUMENT, lines: [] });
  const { component, handle } = await f.overlay.opened;
  f.resize(24, 5);
  const { col, row, width, height } = bounds(handle);
  expect([width, height]).toEqual([24, 5]);
  const render = () => component.render(width);
  const initial = render();
  const thumb = initial.findIndex((line) => line.includes("┃"));
  expect(thumb).toBeGreaterThan(0);
  const x = col + width - 1;
  const top = row + thumb + 1;
  f.send(`\x1b[<0;${x};${top + 1}M`);
  f.send(`\x1b[<0;${x};${top + 1}m`);
  expect(render().findIndex((line) => line.includes("┃"))).toBe(thumb + 1);
  f.send(`\x1b[<0;${x};${top + 1}M`);
  f.send(`\x1b[<32;${x};${top}M`);
  f.send(`\x1b[<0;${x};${top}m`);
  expect(plain(render())).toBe(plain(initial));
  f.send("\x1b");
  await running;
});

test("a compact floating review respects the fixed one-row page size", async (t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, {
    ...DOCUMENT,
    lines: [],
    viewportSize: 1,
    content: "first\nsecond\nthird",
  });
  const { component, handle } = await f.overlay.opened;
  f.resize(24, 5);
  const render = () => plain(component.render(bounds(handle).width));
  expect(render()).toContain("first");
  expect(render()).not.toContain("second");
  f.send("\x1b[6~");
  expect(render()).toContain("second");
  expect(render()).not.toContain("third");
  f.send("\x1b");
  await running;
});

test("a one-row scrollbar drags relative to the starting document offset", async (t) => {
  const f = fixture(t, "fullscreen");
  const running = runDocumentReview(f.ctx, { ...DOCUMENT, lines: [], viewportSize: 1 });
  const { component, handle } = await f.overlay.opened;
  const { col, row, width } = bounds(handle);
  const render = () => component.render(width);
  const initial = render();
  const thumb = initial.findIndex((line) => line.includes("┃"));
  expect(thumb).toBeGreaterThan(0);
  const x = col + width - 1;
  const y = row + thumb + 1;
  f.send(`\x1b[<0;${x};${y}M`);
  f.send(`\x1b[<32;${x};${y + 1}M`);
  expect(plain(render())).toContain("-old value");
  f.send(`\x1b[<32;${x};${y}M`);
  f.send(`\x1b[<0;${x};${y}m`);
  expect(plain(render())).toBe(plain(initial));
  f.send("\x1b");
  await running;
});
