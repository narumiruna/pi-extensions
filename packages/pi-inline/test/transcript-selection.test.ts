import { getMarkdownTheme, initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
  getOsc8LinkAtColumn,
  Markdown,
  ScrollView,
  setCapabilityOverrides,
  sliceByColumn,
  stripTerminalSequences,
  type Terminal,
  TuiAltScreen,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createTranscriptSelection } from "../src/transcript-selection.js";

const table = `| 品項 | 數量 | 單價 |
| --- | ---: | ---: |
| 蘋果 | 3 | NT$30 |
| 香蕉 | 2 | NT$20 |
| 橘子 | 5 | NT$15 |`;

beforeAll(() => {
  initTheme("dark", false);
  setCapabilityOverrides({ hyperlinks: true });
});
afterAll(() => setCapabilityOverrides({}));

const theme = {
  fg: (_role: string, text: string) => `\x1b[36m${text}\x1b[39m`,
  bg: (_role: string, text: string) => `\x1b[44m${text}\x1b[49m`,
} as unknown as Theme;

function fixture(
  onTestFinished: (cleanup: () => void) => void,
  {
    source = table,
    copyOnSelect = true,
    enabled = true,
    width = 48,
    rows = 20,
    isStreaming = false,
    user = false,
  } = {},
) {
  let input: ((data: string) => void) | undefined;
  let columns = width;
  const noop = () => {};
  const terminal: Terminal = {
    rows,
    get columns() {
      return columns;
    },
    kittyProtocolActive: false,
    start(onInput) {
      input = onInput;
    },
    stop: noop,
    drainInput: async () => {},
    write: noop,
    moveBy: noop,
    hideCursor: noop,
    showCursor: noop,
    clearLine: noop,
    clearFromCursor: noop,
    clearScreen: noop,
    setTitle: noop,
    setProgress: noop,
    setProgramStatus: noop,
  };
  const copySelection = vi.fn(async (_text: string): Promise<boolean> => true);
  const openUrl = vi.fn();
  const tui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect, copySelection, openUrl });
  const flash = vi.spyOn(tui, "flash");
  const selection = enabled ? createTranscriptSelection(tui, theme, undefined) : undefined;
  if (enabled) expect(selection).toBeDefined();
  const userStyle = user
    ? {
        color: (text: string) => theme.fg("userMessageText", text),
        bgColor: (text: string) => theme.bg("userMessageBg", text),
      }
    : undefined;
  const markdown = new Markdown(source, 1, 0, getMarkdownTheme(), userStyle, {
    preserveBackslashEscapes: user,
    preserveOrderedListMarkers: user,
    transform: (text, availableWidth) =>
      selection?.transform(text, { messageType: user ? "user" : "assistant", availableWidth, isStreaming }) ?? text,
  });
  const scrollView = new ScrollView(markdown, { primary: true });
  tui.setLayoutRoot(scrollView);
  tui.start();
  onTestFinished(() => {
    selection?.dispose();
    tui.stop();
  });
  const render = () => tui.renderNow();
  render();
  function point(needle: string, occurrence = 0) {
    for (const [y, line] of tui.getScreenLines().entries()) {
      const plain = stripTerminalSequences(line);
      const index = plain.indexOf(needle);
      if (index < 0 || occurrence-- > 0) continue;
      return { x: visibleWidth(plain.slice(0, index)), y };
    }
    throw new Error(`Could not find ${needle}`);
  }
  function mouse(button: number, { x, y }: { x: number; y: number }, release = false) {
    input?.(`\x1b[<${button};${x + 1};${y + 1}${release ? "m" : "M"}`);
    render();
  }
  const drag = (from: ReturnType<typeof point>, to: ReturnType<typeof point>) => {
    mouse(0, from);
    mouse(32, to);
    mouse(0, to, true);
  };
  function highlighted({ x, y }: ReturnType<typeof point>) {
    return sliceByColumn(tui.getScreenLines()[y] ?? "", x, 2, true).includes("\x1b[7m");
  }
  return {
    tui,
    copySelection,
    openUrl,
    flash,
    markdown,
    point,
    mouse,
    drag,
    render,
    highlighted,
    selection,
    resize(width: number) {
      columns = width;
      render();
    },
    send(data: string) {
      input?.(data);
      render();
    },
  };
}

const nested = "> First level.\n>\n> > Second level.\n> >\n> > > Third level.";

test.for([false, true])("selects nested quote text without borders (reverse: %s)", (reverse, { onTestFinished }) => {
  const f = fixture(onTestFinished, { source: nested });
  const from = f.point("First");
  const to = f.point(".", 2);
  f.drag(reverse ? to : from, reverse ? from : to);
  expect(f.highlighted(f.point("Second"))).toBe(true);
  expect(f.highlighted(f.point("│", 2))).toBe(false);
  expect(f.highlighted(f.point("│ Third"))).toBe(false);
  expect(f.copySelection.mock.calls).toEqual([["First level.\n\nSecond level.\n\nThird level."]]);
});

test("uses the pressed border, not the sorted selection start, to keep Markdown levels", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { source: nested });
  const inner = f.point("│ Third");
  f.drag(f.point("│"), f.point(".", 2));
  expect(f.highlighted(inner)).toBe(true);
  expect(f.copySelection.mock.calls).toEqual([[nested]]);
  f.drag(inner, f.point("First"));
  expect(f.copySelection.mock.lastCall).toEqual([nested]);
  f.drag(f.point(".", 2), f.point("│"));
  expect(f.copySelection.mock.lastCall).toEqual(["First level.\n\nSecond level.\n\nThird level."]);
  f.drag(inner, f.point("d level", 1));
  expect(f.copySelection.mock.lastCall).toEqual(["> > > Third"]);
});

test("includes both endpoint lines when dragging along a quote border", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { source: nested });
  const first = f.point("│");
  const last = f.point("│", 4);
  f.drag(first, last);
  expect(f.highlighted(f.point("Third"))).toBe(true);
  f.drag(last, first);
  expect(f.copySelection.mock.calls).toEqual([[nested], [nested]]);
});

test.for([false, true])(
  "preserves the quote display, links and literal bars (user: %s)",
  (user, { onTestFinished }) => {
    const source = "> [Docs](https://example.com)\n> │ **example**\n> > nested";
    const f = fixture(onTestFinished, { source, user });
    const baseline = fixture(onTestFinished, { source, user, enabled: false });
    const id = /pi-inline-quote-[a-f0-9]{64}/.exec(f.tui.getScreenLines().join("\n"))?.[0];
    expect(id).toBeDefined();
    const marker = `\x1b]8;id=${id};\x07`;
    expect(f.tui.getScreenLines().map((line) => line.replace(marker, ""))).toEqual(baseline.tui.getScreenLines());
    const link = f.point("Docs");
    f.mouse(0, link);
    f.mouse(0, link, true);
    expect(f.openUrl.mock.calls).toEqual([["https://example.com"]]);
    f.drag(f.point("│ example"), f.point("nested"));
    expect(f.copySelection.mock.calls).toEqual([["│ example\n\nn"]]);
  },
);

test("distinguishes automatic wraps from explicit breaks and respects partial wide characters", ({
  onTestFinished,
}) => {
  const line =
    "Use Three.js to recreate this building 🏠 with first-person controls and a day/night toggle 🌗, matching the details in the photo.";
  const f = fixture(onTestFinished, { source: `> ${line}`, width: 78 });
  const start = f.point("🏠");
  const end = f.point("🌗");
  expect(end.y).toBe(start.y + 1);
  f.drag({ ...start, x: start.x + 1 }, end);
  expect(f.highlighted(f.point("│", 1))).toBe(false);
  expect(f.copySelection.mock.calls).toEqual([["🏠 with first-person controls and a day/night toggle 🌗"]]);
  f.drag(f.point("│"), f.point(".", 1));
  expect(f.copySelection.mock.lastCall).toEqual([`> ${line}`]);
  f.markdown.setText(`> ${line.replace("a day/night", "a\n> day/night")}`);
  f.render();
  f.drag(start, end);
  expect(f.copySelection.mock.lastCall).toEqual(["🏠 with first-person controls and a\nday/night toggle 🌗"]);
});

test("highlights quoted text when the line ends in a zero-width space", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { source: "> ab\u200b" });
  const start = f.point("ab");
  const end = f.point("b");
  f.mouse(0, start);
  f.mouse(32, end);
  expect(f.highlighted(start)).toBe(true);
  f.mouse(0, end, true);
  expect(f.highlighted(start)).toBe(true);
  expect(f.copySelection.mock.calls).toEqual([["ab"]]);
  f.drag(f.point("│"), end);
  expect(f.copySelection.mock.lastCall).toEqual(["> ab"]);
});

test("joins adjacent wide characters across a wrap without inserting a space", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { source: "> 🌅🌞🌇🌙.", width: 10 });
  const start = f.point("🌞");
  const end = f.point("🌙");
  expect(end.y).toBe(start.y + 1);
  f.drag(start, end);
  expect(f.copySelection.mock.lastCall).toEqual(["🌞🌇🌙"]);
});

test("restores word spacing inside wrapped nested quotes on manual copy after a redraw", async ({ onTestFinished }) => {
  const source = "> > Please help me restore the building in the photo.";
  const f = fixture(onTestFinished, { source, width: 24, copyOnSelect: false });
  f.drag(f.point("│ Please"), f.point("."));
  expect(f.copySelection).not.toHaveBeenCalled();
  f.tui.invalidate();
  f.render();
  expect(f.highlighted(f.point("│", 1))).toBe(true);
  expect(await f.tui.copyActiveSelectionToClipboard()).toBe(true);
  expect(f.copySelection.mock.calls).toEqual([[source]]);
});

test("keeps table selection independent and leaves cross-block drags native", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { source: `${nested}\n\n${table}\n\n${nested}`, rows: 30 });
  f.drag(f.point("Second", 1), f.point(".", 5));
  expect(f.copySelection.mock.lastCall).toEqual(["Second level.\n\nThird level."]);
  f.drag(f.point("NT$30"), f.point("NT$20"));
  expect(f.copySelection.mock.lastCall).toEqual(["NT$30\nNT$20"]);
  f.drag(f.point("First"), f.point("First", 1));
  expect(f.copySelection.mock.lastCall?.[0]).toContain("│ │ Second level.");
  expect(f.copySelection.mock.lastCall?.[0]).toContain("NT$30");
});

test("does not decorate streaming text, quoted code, or quote lookalikes", ({ onTestFinished }) => {
  for (const options of [
    { source: nested, isStreaming: true },
    { source: "> ```\n> sample\n> ```" },
    { source: "```\n> example\n```\n\n│ text\n│ text" },
  ]) {
    const f = fixture(onTestFinished, options);
    expect(f.tui.getScreenLines().join("\n")).not.toContain("pi-inline-quote-");
  }
});

test("leaves selection native when message-wide link definitions change the quote layout", ({ onTestFinished }) => {
  const source = "> [Docs][ref]\n> Details\n\n[ref]: https://example.com";
  const f = fixture(onTestFinished, { source });
  f.drag(f.point("Docs"), f.point("Details"));
  expect(f.copySelection.mock.lastCall).toEqual(["Docs\n │ D"]);
});

test("handles a scrolled nested quote when its first line is offscreen", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { source: `${nested}\n\nAfter`, rows: 4 });
  f.tui.scrollBy(2);
  f.render();
  expect(f.tui.getScreenLines().join("\n")).not.toContain("pi-inline-quote-");
  f.drag(f.point("Second"), f.point(".", 1));
  expect(f.copySelection.mock.lastCall).toEqual(["Second level.\n\nThird level."]);
});

test("does not copy a stale quote after replacement or resize", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { source: nested });
  const from = f.point("│");
  const to = f.point("Third");
  f.mouse(0, from);
  f.mouse(32, to);
  f.markdown.setText(nested.replace("Third", "Fourth"));
  f.render();
  expect(f.highlighted(to)).toBe(false);
  f.mouse(0, to, true);
  f.mouse(0, from);
  f.mouse(32, to);
  f.resize(40);
  f.mouse(0, to, true);
  expect(f.tui.hasActiveSelection()).toBe(false);
  expect(f.copySelection).not.toHaveBeenCalled();
});

test("Pi without Inline selects through the neighboring columns", async ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { enabled: false });
  const [first, last, neighbor] = [f.point("NT$30"), f.point("NT$20"), f.point("香蕉")];
  f.drag(first, last);
  await Promise.resolve();
  expect(f.highlighted(neighbor)).toBe(true);
  expect(f.copySelection).toHaveBeenCalledOnce();
  expect(f.copySelection.mock.calls[0][0]).toContain("香蕉");
  expect(f.flash).toHaveBeenCalledWith("Copied!", undefined);
});

test.for([false, true])(
  "highlights only the two price cells and copies once (reverse: %s)",
  async (reverse, { onTestFinished }) => {
    const f = fixture(onTestFinished);
    const points = [f.point("NT$30"), f.point("NT$20")] as const;
    const [from, to] = reverse ? [points[1], points[0]] : points;
    f.mouse(0, from);
    f.mouse(32, to);
    for (const text of ["NT$30", "NT$20"]) {
      const { x, y } = f.point(text);
      expect(f.highlighted({ x: x + 4, y }), JSON.stringify(f.tui.getScreenLines()[y])).toBe(true);
    }
    for (const text of ["蘋果", "香蕉", "NT$15", "單價"]) expect(f.highlighted(f.point(text))).toBe(false);
    expect(f.copySelection).not.toHaveBeenCalled();
    f.mouse(0, to, true);
    await Promise.resolve();
    expect(f.copySelection.mock.calls).toEqual([["NT$30\nNT$20"]]);
    expect(f.flash.mock.calls).toEqual([["Copied!", undefined]]);
  },
);

test("honors Pi's Copy on select setting and keeps the native manual copy path", async ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { copyOnSelect: false });
  const from = f.point("NT$30");
  const to = f.point("NT$20");
  f.drag(from, to);
  expect(f.highlighted(from)).toBe(true);
  expect(f.tui.hasActiveSelection()).toBe(true);
  expect(f.copySelection).not.toHaveBeenCalled();
  expect(f.flash).not.toHaveBeenCalled();
  expect(await f.tui.copyActiveSelectionToClipboard()).toBe(true);
  expect(f.copySelection.mock.calls).toEqual([["NT$30\nNT$20"]]);
  f.tui.setCopyOnSelect(true);
  f.drag(from, to);
  expect(f.copySelection.mock.calls).toEqual([["NT$30\nNT$20"], ["NT$30\nNT$20"]]);
});

test("ignores a lone empty cell but preserves it when the selection expands", async ({ onTestFinished }) => {
  const source = "| A | B |\n|---|---|\n|   | X |";
  const f = fixture(onTestFinished, { source, copyOnSelect: false });
  const border = f.point("│   │");
  const empty = { ...border, x: border.x + 1 };
  f.drag(empty, { ...empty, x: empty.x + 1 });
  expect(f.tui.hasActiveSelection()).toBe(false);
  expect(f.highlighted(empty)).toBe(false);
  expect(await f.tui.copyActiveSelectionToClipboard()).toBe(false);
  expect(f.copySelection).not.toHaveBeenCalled();

  f.drag(empty, f.point("X"));
  expect(f.highlighted(empty)).toBe(true);
  expect(await f.tui.copyActiveSelectionToClipboard()).toBe(true);
  expect(f.copySelection.mock.calls).toEqual([["\tX"]]);
});

test("keeps a table selection available for manual copy after an unchanged redraw", async ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { copyOnSelect: false });
  const [first, last] = [f.point("NT$30"), f.point("NT$20")];
  f.drag(first, last);
  expect(f.highlighted(first)).toBe(true);
  f.tui.invalidate();
  f.render();
  expect(f.highlighted(first)).toBe(true);
  expect(f.highlighted(last)).toBe(true);
  expect(f.copySelection).not.toHaveBeenCalled();
  expect(await f.tui.copyActiveSelectionToClipboard()).toBe(true);
  expect(f.copySelection.mock.calls).toEqual([["NT$30\nNT$20"]]);
});

test("clears a retained selection if the same table renders different values", async ({ onTestFinished }) => {
  const source = table.replace("蘋果", "[蘋果](https://example.com)");
  const f = fixture(onTestFinished, { source, copyOnSelect: false, width: 70 });
  const tableMarker = /pi-inline-table-[a-f0-9]{64}/;
  const marker = () => tableMarker.exec(f.tui.getScreenLines().join("\n"))?.[0];
  const original = marker();
  expect(original).toBeDefined();
  f.drag(f.point("蘋果"), f.point("香蕉"));
  expect(f.tui.hasActiveSelection()).toBe(true);
  setCapabilityOverrides({ hyperlinks: false });
  onTestFinished(() => setCapabilityOverrides({ hyperlinks: true }));
  f.tui.invalidate();
  f.render();
  expect(marker()).toBe(original);
  const updated = f.point("蘋果 (https://example.com)");
  expect(f.highlighted(updated)).toBe(false);
  expect(await f.tui.copyActiveSelectionToClipboard()).toBe(false);
  expect(f.copySelection).not.toHaveBeenCalled();
  f.drag(updated, f.point("香蕉"));
  expect(await f.tui.copyActiveSelectionToClipboard()).toBe(true);
  expect(f.copySelection.mock.calls).toEqual([["蘋果 (https://example.com)\n香蕉"]]);
});

test("lets Pi report clipboard failure instead of showing Copied!", async ({ onTestFinished }) => {
  const f = fixture(onTestFinished);
  f.copySelection.mockResolvedValue(false);
  f.drag(f.point("NT$30"), f.point("NT$20"));
  await Promise.resolve();
  expect(f.copySelection.mock.calls).toEqual([["NT$30\nNT$20"]]);
  expect(f.flash.mock.calls.map(([message]) => message)).toEqual(["Copy failed"]);
});

test("copies rows and columns in display order without borders or Markdown formatting", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { source: table.replace(" 3 ", " **3** ") });
  f.drag(f.point("NT$20"), f.point("3    │"));
  expect(f.copySelection.mock.calls).toEqual([["3\tNT$30\n2\tNT$20"]]);
});

test("copies the complete value of each selected wrapped cell", ({ onTestFinished }) => {
  const source = "| Item | Price |\n| --- | --- |\n| Apples | 123456789longword |\n| Pears | twenty one coins |";
  const f = fixture(onTestFinished, { width: 17, source });
  const [from, to] = [f.point("6789l"), f.point("twen")];
  f.drag(from, to);
  expect(f.highlighted(f.point("12345"))).toBe(true);
  expect(f.highlighted(f.point("coins"))).toBe(true);
  expect(f.copySelection.mock.calls).toEqual([["123456789longword\ntwenty one coins"]]);
});

test("marks only real Markdown grids, including when the same table occurs twice", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, {
    rows: 35,
    source: `${table}\n\n${table}\n\n\`\`\`text\n┌───┬───┐\n│ A │ B │\n├───┼───┤\n│ C │ D │\n└───┴───┘\n\`\`\``,
  });
  f.drag(f.point("NT$30", 1), f.point("NT$20", 1));
  expect(f.copySelection.mock.calls).toEqual([["NT$30\nNT$20"]]);
  f.drag(f.point("NT$15"), f.point("NT$30", 1));
  expect(f.copySelection.mock.lastCall?.[0]).toContain("蘋果");
  f.drag(f.point("B │"), f.point("D │"));
  expect(f.copySelection.mock.lastCall?.[0]).toContain("┼");
});

test("preserves the native rendering and color of a user table", ({ onTestFinished }) => {
  const source = table.replace("品項", "[品項](https://example.com)");
  const f = fixture(onTestFinished, { source, user: true });
  const baseline = fixture(onTestFinished, { source, user: true, enabled: false });
  const tag = "\x1b\\]8;id=pi-inline-table-[a-f0-9]{64};\x07";
  const marker = new RegExp(`(?:\x1b\\[36m${tag}\x1b\\[39m|${tag})`, "g");
  expect(f.tui.getScreenLines().some((line) => line.includes("pi-inline-table-"))).toBe(true);
  expect(f.tui.getScreenLines().map((line) => line.replace(marker, ""))).toEqual(baseline.tui.getScreenLines());
  f.drag(f.point("NT$30"), f.point("NT$20"));
  expect(f.copySelection.mock.calls).toEqual([["NT$30\nNT$20"]]);
});

test("selects a scrolled table whose header is offscreen", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { source: `${table}\n\nAfter the table.`, rows: 6 });
  f.tui.scrollBy(3);
  f.render();
  expect(f.tui.getScreenLines().some((line) => line.includes("pi-inline-table-"))).toBe(false);
  f.drag(f.point("NT$30"), f.point("NT$20"));
  expect(f.copySelection.mock.calls).toEqual([["NT$30\nNT$20"]]);
});

test("leaves viewport selection native while an overlay is open", ({ onTestFinished }) => {
  const f = fixture(onTestFinished);
  const overlay = f.tui.showOverlay({ render: () => ["overlay"], invalidate() {} }, { row: 12, col: 0, width: 8 });
  f.render();
  f.drag(f.point("NT$30"), f.point("NT$20"));
  expect(f.copySelection.mock.lastCall?.[0]).toContain("香蕉");
  overlay.hide();
});

test("does not decorate streaming tables or too-narrow Markdown fallbacks", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { isStreaming: true });
  expect(f.tui.getScreenLines().some((line) => line.includes("pi-inline-table-"))).toBe(false);
  const narrow = fixture(onTestFinished, { width: 12 });
  expect(narrow.tui.getScreenLines().some((line) => line.includes("pi-inline-table-"))).toBe(false);
});

test("keeps existing hyperlinks, ordinary drags and double-click selection", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, {
    source: `First ordinary text\n\n${table.replace("品項", "[品項](https://example.com)")}`,
  });
  const link = f.point("品項");
  expect(getOsc8LinkAtColumn(f.tui.getScreenLines()[link.y], link.x)).toBe("https://example.com");
  f.mouse(0, link);
  f.mouse(0, link, true);
  expect(f.openUrl.mock.calls).toEqual([["https://example.com"]]);
  const point = f.point("NT$30");
  f.mouse(0, point);
  f.mouse(0, point, true);
  f.mouse(0, point);
  f.mouse(0, point, true);
  expect(f.copySelection.mock.lastCall?.[0]).toBe("NT");
  f.drag(f.point("ordinary"), f.point("text"));
  expect(f.copySelection.mock.lastCall?.[0]).toBe("ordinary t");
});

test("focus loss, resize and disposal do not copy or keep a stale rectangle", ({ onTestFinished }) => {
  const f = fixture(onTestFinished);
  const start = f.point("NT$30");
  const end = f.point("NT$20");
  f.mouse(0, start);
  f.mouse(32, end);
  f.send("\x1b[O");
  f.mouse(0, end, true);
  expect(f.copySelection).not.toHaveBeenCalled();
  expect(f.tui.hasActiveSelection()).toBe(false);
  f.mouse(0, start);
  f.mouse(32, end);
  f.resize(40);
  f.mouse(0, end, true);
  expect(f.copySelection).not.toHaveBeenCalled();
  expect(f.tui.hasActiveSelection()).toBe(false);
  f.drag(f.point("NT$30"), f.point("NT$20"));
  expect(f.copySelection.mock.calls).toEqual([["NT$30\nNT$20"]]);
  f.selection?.dispose();
  expect(Object.hasOwn(f.tui, "getSelectionBounds")).toBe(false);
  expect(f.tui.hasActiveSelection()).toBe(false);
  f.drag(f.point("NT$30"), f.point("NT$20"));
  expect(f.copySelection.mock.lastCall?.[0]).toContain("香蕉");
});

test("does not copy a table that was replaced during a drag", ({ onTestFinished }) => {
  const f = fixture(onTestFinished);
  f.mouse(0, f.point("NT$30"));
  f.mouse(32, f.point("NT$20"));
  f.markdown.setText(table.replace("NT$20", "NT$90"));
  f.render();
  const end = f.point("NT$90");
  expect(f.highlighted(end)).toBe(false);
  f.mouse(0, end, true);
  expect(f.copySelection).not.toHaveBeenCalled();
  expect(f.tui.hasActiveSelection()).toBe(false);
});

test("leaves a fullscreen host without the required capability untouched", ({ onTestFinished }) => {
  const f = fixture(onTestFinished, { enabled: false });
  Object.defineProperty(f.tui, "getSelectionSourceLine", { value: undefined, configurable: true });
  expect(createTranscriptSelection(f.tui, theme, undefined)).toBeUndefined();
  expect(Object.hasOwn(f.tui, "getSelectionBounds")).toBe(false);
});
