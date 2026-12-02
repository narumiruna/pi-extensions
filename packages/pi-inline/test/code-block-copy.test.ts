import { getMarkdownTheme, initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
  getOsc8LinkAtColumn,
  Markdown,
  ScrollView,
  stripTerminalSequences,
  type Terminal,
  TuiAltScreen,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { CodeBlockCopyButtonPosition, CodeBlockCopyMode } from "../src/settings.js";
import { createTranscriptCopy } from "../src/transcript-copy.js";

// biome-ignore lint/suspicious/noControlCharactersInRegex: The renderer uses OSC 8 and SGR.
const meta = /\x1b\]8;id=pi-inline-code-(?:end;\x07|[a-f0-9]{64}-\d+-[cbr]-\d+-\d+;\x07\x1b\[39m)/g;
const removeMeta = (text: string) => text.replace(meta, "");
const buttonBackground = "\x1b[44m";
const theme = {
  fg: (_role: string, text: string) => text,
  bg: (role: string, text: string) => (role === "selectedBg" ? `${buttonBackground}${text}\x1b[49m` : text),
} as unknown as Theme;
const alt = {
  mode: "fullscreen",
  getScreenLines: () => [],
  hasActiveSelection: () => false,
  viewportTop: 0,
  invalidate() {},
  requestRender() {},
} as unknown as TuiAltScreen;
const context = (availableWidth: number) => ({ messageType: "assistant" as const, isStreaming: false, availableWidth });

beforeAll(() => initTheme("dark", false));
afterEach(() => vi.useRealTimers());

const body = [
  "const example = '12345 很長的文字 67890';",
  "\t// <!-- literal comment -->",
  "",
  "console.log(example);  ",
].join("\n");
const code = `\`\`\`js\n${body}\n\`\`\``;

test.each([12, 23, 80])("renders the same styled rows and cell widths at width %i", (width) => {
  const markdownTheme = getMarkdownTheme();
  const probe = createTranscriptCopy(alt, theme, undefined, vi.fn(), vi.fn());
  probe.setMode("click");
  const source = `Before\n${code}\nAfter\n\n~~~txt\nmore\n~~~`;
  const original = new Markdown(source, 1, 0, markdownTheme).render(width);
  const rows = new Markdown(source, 1, 0, markdownTheme, undefined, {
    transform: (text, availableWidth) => probe.transform(text, context(availableWidth)),
  }).render(width);
  expect(rows.some((line) => line.includes("pi-inline-code-"))).toBe(true);
  expect(rows.map(removeMeta)).toEqual(original);
  expect(rows.map(visibleWidth)).toEqual(original.map(visibleWidth));

  expect(
    rows.every((line) =>
      Array.from({ length: width }, (_, x) => getOsc8LinkAtColumn(line, x)).every((url) => url === undefined),
    ),
  ).toBe(true);
});

test.each([
  "```txt\nunclosed",
  "`inline code`",
  "> ```\n> quoted\n> ```",
  "```\n```",
  `$$\n${code}\n$$`,
  "```js\nx\n```\u00a0",
  "```js\nx\n```\t\nUnrelated prose\n```",
])("does not tag unsupported code: %j", (source) => {
  const probe = createTranscriptCopy(alt, theme, undefined, vi.fn(), vi.fn());
  probe.setMode("click");
  expect(probe.transform(source, context(80))).toBe(source);
});

test.each([
  ["regular mode", { mode: "regular" }],
  ["no screen lines", { getScreenLines: undefined }],
  ["no selection check", { hasActiveSelection: undefined }],
  ["no viewport offset", { viewportTop: undefined }],
] as const)("leaves Markdown and mouse input alone with %s", async (_name, overrides) => {
  const tui = { ...alt, ...overrides } as unknown as TuiAltScreen;
  const write = vi.fn();
  const copy = createTranscriptCopy(tui, theme, undefined, write, vi.fn());
  copy.setMode("button");
  expect(copy.transform(code, context(80))).toBe(code);
  copy.observe("\x1b[<0;1;1M");
  copy.observe("\x1b[<0;1;1m");
  await Promise.resolve();
  expect(write).not.toHaveBeenCalled();
});

test("does not decorate while off, streaming, or outside supported message types", () => {
  const copy = createTranscriptCopy(alt, theme, undefined, vi.fn(), vi.fn());
  expect(copy.transform(code, context(80))).toBe(code);
  copy.setMode("click");
  expect(copy.transform(code, { ...context(80), isStreaming: true })).toBe(code);
  expect(copy.transform(code, { ...context(80), messageType: "assistant-thinking" })).toBe(code);
});

test.each([
  { style: "icon", position: "left", width: 40, label: " 📋 ", start: 0 },
  { style: "icon", position: "left", width: 4, label: " 📋 ", start: 0 },
  { style: "icon", position: "left", width: 3, label: undefined, start: undefined },
  { style: "icon", position: "right", width: 40, label: " 📋 ", start: 35 },
  { style: "icon", position: "right", width: 4, label: " 📋 ", start: 0 },
  { style: "text", position: "left", width: 40, label: " Copy code ", start: 0 },
  { style: "text", position: "left", width: 10, label: " Copy ", start: 0 },
  { style: "text", position: "left", width: 5, label: undefined, start: undefined },
  { style: "text", position: "right", width: 40, label: " Copy code ", start: 28 },
  { style: "text", position: "right", width: 11, label: " Copy ", start: 4 },
] as const)("aligns the $style button $position at $width columns", ({ style, position, width, label, start }) => {
  const copy = createTranscriptCopy(alt, theme, undefined, vi.fn(), vi.fn());
  copy.setButtonPosition(position);
  copy.setButtonStyle(style);
  copy.setMode("button");
  const rows = new Markdown(code, 0, 0, getMarkdownTheme(), undefined, {
    transform: (source, availableWidth) => copy.transform(source, context(availableWidth)),
  }).render(width);
  expect(rows.every((line) => visibleWidth(line) <= width)).toBe(true);
  const buttonRows = rows.filter(
    (line) =>
      line.includes("pi-inline-code-") && ["📋", "Copy", "Copy code"].includes(stripTerminalSequences(line).trim()),
  );
  if (label === undefined) {
    expect(buttonRows).toEqual([]);
    return;
  }
  expect(buttonRows).toHaveLength(1);
  const [row] = buttonRows;
  if (style === "text") expect(row).toContain(`${buttonBackground}${label}\x1b[49m`);
  else expect(row).not.toContain(buttonBackground);
  expect(stripTerminalSequences(row).trimEnd()).toBe(" ".repeat(start) + label.trimEnd());
});

function fullscreen(
  onTestFinished: (cleanup: () => void) => void,
  mode: CodeBlockCopyMode = "click",
  position: CodeBlockCopyButtonPosition = "left",
) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const longBody = [
    ...Array.from({ length: 24 }, (_, index) => `const row${index} = "long-line-${index}-visible-target";`),
    "\t// trailing blanks  ",
  ].join("\n");
  const source = `Before\n\n\`\`\`js\n${longBody}\n\`\`\`\n\nAfter`;
  let onInput: ((data: string) => void) | undefined;
  let columns = 28;
  const noop = () => {};
  const terminal: Terminal = {
    rows: 10,
    get columns() {
      return columns;
    },
    kittyProtocolActive: false,
    start(input) {
      onInput = input;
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
  const nativeCopy = vi.fn(async (_text: string): Promise<true> => true);
  const openUrl = vi.fn();
  const tui = new TuiAltScreen(terminal, false, undefined, { copySelection: nativeCopy, openUrl });
  const markdownTheme = getMarkdownTheme();
  const copyCode = vi.fn(async (_text: string): Promise<void> => {});
  const notify = vi.fn();
  const gestures = createTranscriptCopy(tui, theme, undefined, copyCode, notify);
  gestures.setButtonPosition(position);
  gestures.setMode(mode);
  const markdown = new Markdown(source, 1, 0, markdownTheme, undefined, {
    transform: (text, availableWidth) => gestures.transform(text, context(availableWidth)),
  });
  tui.setLayoutRoot(new ScrollView(markdown, { primary: true }));
  tui.start();
  onTestFinished(() => {
    gestures.dispose();
    tui.stop();
  });
  function scroll(lines: number) {
    tui.scrollBy(lines);
    tui.renderNow(true);
  }
  tui.renderNow(true);
  scroll(18);
  function mouse(button: number, x: number, y: number, release = false) {
    const input = `\x1b[<${button};${x + 1};${y + 1}${release ? "m" : "M"}`;
    onInput?.(input);
    gestures.observe(input);
  }
  function click(x: number, y: number) {
    mouse(0, x, y);
    mouse(0, x, y, true);
  }
  return {
    tui,
    nativeCopy,
    copyCode,
    notify,
    openUrl,
    longBody,
    gestures,
    mouse,
    click,
    scroll,
    resize(width: number) {
      columns = width;
      tui.invalidate();
      tui.renderNow(true);
    },
    point(match = "visible") {
      for (const [y, line] of tui.getScreenLines().entries()) {
        const start = stripTerminalSequences(line).indexOf(match);
        if (start >= 0 && line.includes("pi-inline-code-")) return { x: start, y };
      }
      throw new Error("No wrapped target in the visible viewport");
    },
  };
}

test("copies the unwrapped source from the middle of a scrolled block without opening a URL", async ({
  onTestFinished,
}) => {
  const fixture = fullscreen(onTestFinished);
  expect(fixture.tui.getScreenLines().map(stripTerminalSequences).join("\n")).not.toContain("```");
  const { x, y } = fixture.point();
  fixture.click(x, y);
  await vi.advanceTimersByTimeAsync(500);
  expect(fixture.copyCode).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fixture.copyCode.mock.calls).toEqual([[fixture.longBody]]);
  expect(fixture.nativeCopy).not.toHaveBeenCalled();
  expect(fixture.openUrl).not.toHaveBeenCalled();
  expect(fixture.notify).not.toHaveBeenCalled();
  fixture.tui.renderNow(true);
  expect(stripTerminalSequences(fixture.tui.getScreenLines()[0]).trimEnd()).toMatch(/Copied!$/u);
});

test.for([0, 1])(
  "copies after a released click followed by pointer motion (%i cells)",
  async (offset, { onTestFinished }) => {
    const fixture = fullscreen(onTestFinished);
    const { x, y } = fixture.point();
    fixture.click(x, y);
    await vi.advanceTimersByTimeAsync(10);
    fixture.mouse(35, x + offset, y);
    await vi.advanceTimersByTimeAsync(490);
    expect(fixture.copyCode).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fixture.copyCode.mock.calls).toEqual([[fixture.longBody]]);
    expect(fixture.nativeCopy).not.toHaveBeenCalled();
  },
);

test.for([
  ["left", -1],
  ["left", 0],
  ["left", 1],
  ["left", 2],
  ["right", -1],
  ["right", 0],
  ["right", 1],
  ["right", 2],
] as const)(
  "copies immediately within the icon hit area (%s, offset %i)",
  async ([position, offset], { onTestFinished }) => {
    const fixture = fullscreen(onTestFinished, "button", position);
    const bodyPoint = fixture.point();
    fixture.click(bodyPoint.x, bodyPoint.y);
    await vi.advanceTimersByTimeAsync(501);
    expect(fixture.copyCode).not.toHaveBeenCalled();
    fixture.scroll(200);
    const button = fixture.point("📋");
    for (const outside of [-2, 3]) {
      fixture.click(button.x + outside, button.y);
      await Promise.resolve();
    }
    expect(fixture.copyCode).not.toHaveBeenCalled();
    fixture.click(button.x + offset, button.y);
    await Promise.resolve();
    expect(fixture.copyCode.mock.calls).toEqual([[fixture.longBody]]);
    await Promise.resolve();
    expect(fixture.notify).not.toHaveBeenCalled();
    fixture.tui.renderNow(true);
    expect(stripTerminalSequences(fixture.tui.getScreenLines()[0]).trimEnd()).toMatch(/Copied!$/u);
  },
);

test.each(["click", "button"] as const)(
  "preserves the copy target and custom indentation in a user message (%s)",
  (mode) => {
    const user = {
      fg: (role: string, text: string) => (role === "userMessageText" ? `\x1b[35m${text}\x1b[39m` : text),
      bg: (role: string, text: string) => `${role === "selectedBg" ? buttonBackground : "\x1b[46m"}${text}\x1b[49m`,
    } as unknown as Theme;
    const probe = createTranscriptCopy(alt, user, "    ", vi.fn(), vi.fn());
    probe.setMode(mode);
    const source = `Before\n${code}\nAfter`;
    const result = probe.transform(source, { ...context(60), messageType: "user" });
    expect(result).toContain("pi-inline-code-");
    if (mode === "button") expect(result).toContain(" 📋 ");
    expect(result).not.toContain(buttonBackground);
  },
);

test.for([2, 3])("preserves Pi's native selection after %i clicks", async (clicks, { onTestFinished }) => {
  const fixture = fullscreen(onTestFinished);
  const { x, y } = fixture.point();
  for (let index = 0; index < clicks; index++) {
    fixture.click(x, y);
    await vi.advanceTimersByTimeAsync(30);
  }
  await vi.advanceTimersByTimeAsync(501);
  expect(fixture.copyCode).not.toHaveBeenCalled();
  const last = fixture.nativeCopy.mock.lastCall?.[0];
  expect(last).toContain("visible");
  expect(last).not.toBe(fixture.longBody);
  expect(last).not.toContain("pi-inline-probe");
});

test("suppresses concurrent copies and ignores an old result after the mode changes", async ({ onTestFinished }) => {
  const fixture = fullscreen(onTestFinished);
  const publication = Promise.withResolvers<void>();
  fixture.copyCode.mockReturnValueOnce(publication.promise);
  const { x, y } = fixture.point();
  fixture.click(x, y);
  await vi.advanceTimersByTimeAsync(501);
  fixture.click(x, y);
  await vi.advanceTimersByTimeAsync(501);
  expect(fixture.copyCode).toHaveBeenCalledOnce();
  fixture.gestures.setMode("off");
  publication.resolve();
  await Promise.resolve();
  expect(fixture.notify).not.toHaveBeenCalled();
  fixture.tui.renderNow(true);
  expect(fixture.tui.getScreenLines().map(stripTerminalSequences).join("\n")).not.toContain("Copied!");
});

test("reports a clipboard failure without retrying", async ({ onTestFinished }) => {
  const fixture = fullscreen(onTestFinished);
  fixture.copyCode.mockRejectedValueOnce(new Error("host detail"));
  const { x, y } = fixture.point();
  fixture.click(x, y);
  await vi.advanceTimersByTimeAsync(501);
  expect(fixture.copyCode).toHaveBeenCalledOnce();
  expect(fixture.notify).toHaveBeenCalledExactlyOnceWith(false, "code");
  fixture.tui.renderNow(true);
  expect(fixture.tui.getScreenLines().map(stripTerminalSequences).join("\n")).not.toContain("Copied!");
});

test("a drag copies only Pi's native selection", async ({ onTestFinished }) => {
  const fixture = fullscreen(onTestFinished);
  const { x, y } = fixture.point();
  fixture.mouse(0, x, y);
  fixture.mouse(32, x + 4, y);
  fixture.mouse(0, x + 4, y, true);
  await vi.advanceTimersByTimeAsync(501);
  expect(fixture.copyCode).not.toHaveBeenCalled();
  expect(fixture.nativeCopy.mock.calls).toEqual([["visib"]]);
});

test.for(["scroll", "wheel", "resize", "dispose", "overlay"] as const)(
  "cancels a pending click on %s",
  async (event, { onTestFinished }) => {
    const fixture = fullscreen(onTestFinished);
    const { x, y } = fixture.point();
    fixture.click(x, y);
    if (event === "scroll") fixture.scroll(2);
    if (event === "wheel") fixture.mouse(65, x, y);
    if (event === "resize") fixture.resize(33);
    if (event === "dispose") fixture.gestures.dispose();
    if (event === "overlay") fixture.tui.showOverlay({ render: () => ["Overlay"], invalidate() {} });
    await vi.advanceTimersByTimeAsync(501);
    expect(fixture.copyCode).not.toHaveBeenCalled();
  },
);
