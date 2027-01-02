import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { copyToClipboard, getMarkdownTheme, initTheme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  getOsc8LinkAtColumn,
  Markdown,
  type OverlayHandle,
  ProcessTerminal,
  ScrollView,
  StdinBuffer,
  setCapabilityOverrides,
  stripTerminalSequences,
  type Terminal,
  TuiAltScreen,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { readExcerpt } from "../src/filelinks.js";
import { startInlineSession, stubRawInput } from "./inline-session-fixture.js";

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@earendil-works/pi-coding-agent")>()),
  VERSION: "99.0.0",
  copyToClipboard: vi.fn(async (_text: string): Promise<void> => {}),
}));
vi.mock("../src/filelinks.js", { spy: true });
vi.mock("../src/settings-menu.js", () => ({ showInlineSettings: vi.fn() }));

let fixtureRoot: string;
let extension: typeof import("../src/index.js").default;

beforeAll(async () => {
  fixtureRoot = await mkdtemp(join(tmpdir(), "pi-inline-fragments-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", join(fixtureRoot, ".agent"));
  ({ default: extension } = await import("../src/index.js"));
  initTheme("dark");
  setCapabilityOverrides({ hyperlinks: true });
});

afterEach(() => {
  vi.mocked(copyToClipboard).mockClear();
  vi.useRealTimers();
});

afterAll(async () => {
  setCapabilityOverrides({});
  vi.unstubAllEnvs();
  await rm(fixtureRoot, { recursive: true, force: true });
});

async function fragmentFixture(onTestFinished: (cleanup: () => void) => void) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(stubRawInput());
  const terminal = new ProcessTerminal();
  vi.spyOn(terminal, "hideCursor").mockImplementation(() => {});
  const columns = vi.spyOn(terminal, "columns", "get").mockReturnValue(80);
  const rows = vi.spyOn(terminal, "rows", "get").mockReturnValue(24);
  const tui = new TuiAltScreen(terminal);
  const session = await startInlineSession(extension, fixtureRoot, tui);
  onTestFinished(session.stop);
  const screen = vi.spyOn(tui, "getScreenLines");
  const flash = vi.spyOn(tui, "flash").mockImplementation(() => {});
  const hide = vi.fn();
  const show = vi.spyOn(tui, "showOverlay").mockReturnValue({ hide } as unknown as OverlayHandle);
  return {
    ...session,
    tui,
    rows,
    columns,
    screen,
    show,
    hide,
    flash,
    draw(source: string, isStreaming = false) {
      const width = terminal.columns;
      const rows = [
        ...new Markdown(session.render(source, "user", width, isStreaming), 0, 0, getMarkdownTheme()).render(width),
      ];
      Object.freeze(rows);
      screen.mockReturnValue(rows);
      expect(rows.every((row) => visibleWidth(row) <= width)).toBe(true);
      return rows;
    },
    async hover(col: number, row = 0) {
      process.stdin.emit("data", `\x1b[<35;${col + 1};${row + 1}M`);
      await vi.advanceTimersByTimeAsync(250);
    },
    nextCard() {
      const card = Promise.withResolvers<Component>();
      show.mockImplementationOnce((component) => {
        card.resolve(component);
        return { hide } as unknown as OverlayHandle;
      });
      return card.promise.then((component) => {
        const width = terminal.columns;
        const lines = component.render(width);
        expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
        return stripTerminalSequences(lines.join("\n"));
      });
    },
  };
}

const fileLabelColumn = visibleWidth("📄\u00a0");

const osc8Params = (line: string) =>
  line
    .split("\x1b]8;")
    .slice(1)
    .map((part) => part.split(";", 1)[0])
    .filter((params) => params.startsWith("id=") && !params.startsWith("id=pi-inline-path-"));

function mouse(col: number, row: number, report: "press" | "release" | "drag") {
  process.stdin.emit(
    "data",
    `\x1b[<${report === "drag" ? 32 : 0};${col + 1};${row + 1}${report === "release" ? "m" : "M"}`,
  );
}

async function click(col: number, row = 0) {
  mouse(col, row, "press");
  mouse(col, row, "release");
  await Promise.resolve();
}

function buttonColumn(line: string, label = "📋"): number {
  const text = stripTerminalSequences(line);
  const start = text.indexOf(label);
  expect(start).toBeGreaterThanOrEqual(0);
  return visibleWidth(text.slice(0, start));
}

test("shows left copy buttons on unlisted Pi releases and applies and restores saved settings", async ({
  onTestFinished,
}) => {
  const session = await fragmentFixture(onTestFinished);
  const source = "[[Note]] [README](./README.md)\n\n```js\nconst example = 3;\n```";
  const button = session.draw(source);
  const codeButton = (rows: readonly string[]) => rows.find((line) => stripTerminalSequences(line).trim() === "📋");
  expect(button.join("\n")).toContain("pi-inline-code-");
  expect(buttonColumn(codeButton(button) ?? "")).toBe(1);
  expect(button.join("\n")).toContain("./README.md");
  const saveMode = async (mode: "click" | "button" | "off") => {
    session.settings.mockImplementationOnce(async (_ctx, options) => {
      expect(await options.saveCodeBlockCopyMode(mode, options.signal)).toBe(true);
    });
    await session.runCommand();
  };
  const savePosition = async (position: "left" | "right") => {
    session.settings.mockImplementationOnce(async (_ctx, options) => {
      expect(await options.saveCodeBlockCopyButtonPosition(position, options.signal)).toBe(true);
    });
    await session.runCommand();
  };
  try {
    await savePosition("right");
    const rightColumn = buttonColumn(codeButton(session.draw(source)) ?? "");
    expect(rightColumn).toBeGreaterThan(1);
    await session.startWidget();
    expect(buttonColumn(codeButton(session.draw(source)) ?? "")).toBe(rightColumn);
    await saveMode("click");
    const click = session.draw(source);
    expect(click.join("\n")).toContain("pi-inline-code-");
    expect(codeButton(click)).toBeUndefined();
    await saveMode("off");
    const off = session.draw(source).join("\n");
    expect(off).not.toContain("pi-inline-code-");
    expect(off).toContain("pi-inline-path-");
  } finally {
    await savePosition("left");
    await saveMode("button");
  }
});

test.for([80, 24])("uses a leading file-type copy button at %i columns", async (width, { onTestFinished }) => {
  const session = await fragmentFixture(onTestFinished);
  session.columns.mockReturnValue(width);
  for (const [source, href, icon, label] of [
    ["[README.md](./README.md)", "./README.md", "📄", "README.md"],
    ["[`src/index.ts`](./src/index.ts)", "./src/index.ts", "📄", "src/index.ts"],
    ["[Diagram](./diagram.png)", "./diagram.png", "🖼️", "Diagram"],
    ["[[[Guide]]](./guide%20draft.md)", "./guide%20draft.md", "📄", "\uE0B6\u00a0Guide\u00a0\uE0B4"],
    ["[[[Diagram](./photo.webp)]]", "./photo.webp", "🖼️", "\uE0B6\u00a0Diagram\u00a0\uE0B4"],
  ] as const) {
    const [line] = session.draw(source);
    expect(stripTerminalSequences(line).trimEnd()).toBe(`${icon}\u00a0${label}`);
    const cells = visibleWidth(icon);
    for (let x = 0; x <= cells; x++) expect(getOsc8LinkAtColumn(line, x)).toBeUndefined();
    expect(getOsc8LinkAtColumn(line, cells + 1)).toBe(href);
    const count = vi.mocked(copyToClipboard).mock.calls.length;
    await click(cells);
    await click(cells + 1);
    expect(copyToClipboard).toHaveBeenCalledTimes(count);
    for (let x = 0; x < cells; x++) await click(x);
    expect(vi.mocked(copyToClipboard).mock.calls.slice(count)).toEqual(Array.from({ length: cells }, () => [href]));
  }
});

test("copies the selected Markdown destination, not its label or resolved URL", async ({ onTestFinished }) => {
  const session = await fragmentFixture(onTestFinished);
  const hrefs = ["./not%20present.md#L2-L5", "../missing.png"];
  const [line] = session.draw(`[筆記](${hrefs[0]})[Next](${hrefs[1]})`);
  expect(stripTerminalSequences(line).trimEnd()).toBe("📄\u00a0筆記\u2060🖼️\u00a0Next");
  const second = visibleWidth("📄\u00a0筆記\u2060");
  expect(getOsc8LinkAtColumn(line, fileLabelColumn)).toBe(pathToFileURL(join(fixtureRoot, "not present.md")).href);
  expect(getOsc8LinkAtColumn(line, second + fileLabelColumn)).toBe(hrefs[1]);
  for (const col of [0, 1, second, second + 1]) expect(getOsc8LinkAtColumn(line, col)).toBeUndefined();
  await click(fileLabelColumn);
  await click(second + fileLabelColumn - 1);
  expect(copyToClipboard).not.toHaveBeenCalled();
  await click(1);
  await click(second);
  expect(vi.mocked(copyToClipboard).mock.calls).toEqual(hrefs.map((href) => [href]));
  expect(session.flash).toHaveBeenCalledTimes(2);
});

test.for(["~~~", "```"])(
  "keeps a tab-indented %s fence literal without disabling adjacent links",
  async (fence, { onTestFinished }) => {
    const session = await fragmentFixture(onTestFinished);
    const source = `\t${fence}\n[x](b)\n[[badge]]\n${fence}\n\n[next](c)`;
    const rows = session.draw(source);
    expect(stripTerminalSequences(rows[1]).trim()).toBe("[x](b)");
    expect(stripTerminalSequences(rows[2]).trim()).toBe("[[badge]]");
    expect(rows.slice(0, 4).join("")).not.toContain("pi-inline-path-");
    expect(getOsc8LinkAtColumn(rows[1], 6)).toBeUndefined();
    await click(3, 1);
    expect(copyToClipboard).not.toHaveBeenCalled();
    await click(0, rows.length - 1);
    expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith("c");
  },
);

test("keeps source tabs when decorating a link after a copyable code block", async ({ onTestFinished }) => {
  const session = await fragmentFixture(onTestFinished);
  const rows = session.draw("~~~\n\t[x](b)\n~~~\n\n[next](c)");
  const button = rows.findIndex((line) => line.includes("📋"));
  expect(button).toBeGreaterThan(0);
  await click(buttonColumn(rows[button]), button);
  await click(0, rows.length - 1);
  expect(vi.mocked(copyToClipboard).mock.calls).toEqual([["\t[x](b)"], ["c"]]);
});

test("keeps the file action after a code span that looks like a link start", async ({ onTestFinished }) => {
  const session = await fragmentFixture(onTestFinished);
  const [line] = session.draw("`[x](`[next](c))");
  expect(stripTerminalSequences(line).replaceAll("\u2060", "").trimEnd()).toBe("[x](📄\u00a0next)");
  const icon = buttonColumn(line, "📄");
  expect(getOsc8LinkAtColumn(line, icon + fileLabelColumn)).toBe("c");
  await click(icon);
  expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith("c");
});

test.for(["[x](<a\tb.md>)", "[[[x]]](<a\tb.md>)"])(
  "leaves a link with a tab in the destination untouched: %s",
  async (source, { onTestFinished }) => {
    const session = await fragmentFixture(onTestFinished);
    expect(session.render(source, "user", 80)).toBe(source);
    const [line] = session.draw(source);
    expect(line).not.toContain("pi-inline-path-");
    await click(0);
    expect(copyToClipboard).not.toHaveBeenCalled();
  },
);

test.for([
  { link: "[x]([[)", href: "[[", suffix: "]])" },
  { link: "[x]([[badge]])", href: "[[badge]]", suffix: "!" },
  { link: "[x]([nested](y))", href: "[nested](y)", suffix: "!" },
  { link: "[x](a[[[)", href: "a[[[", suffix: "]]](u))" },
  { link: '[x](a\t"[[title]]")', href: "a", suffix: "!" },
])(
  "keeps the original destination and following text for $link",
  async ({ link, href, suffix }, { onTestFinished }) => {
    const session = await fragmentFixture(onTestFinished);
    const [line] = session.draw(`${link}${suffix} [next](c)`);
    expect(getOsc8LinkAtColumn(line, fileLabelColumn)).toBe(href);
    expect(stripTerminalSequences(line).trimEnd()).toBe(`📄\u00a0x${suffix} 📄\u00a0next`);
    await click(0);
    expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith(href);
  },
);

test("previews a workspace file URL and copies its original escapes and line anchor", async ({ onTestFinished }) => {
  const session = await fragmentFixture(onTestFinished);
  const path = join(fixtureRoot, "notes #1.md");
  await writeFile(path, "# First line\nSecond line\n");
  const url = pathToFileURL(path).href;
  for (const href of [url, `${url}#L2`]) {
    const [row] = session.draw(`[Notes](${href})`);
    expect(getOsc8LinkAtColumn(row, fileLabelColumn)).toBe(url);
    expect(osc8Params(row)).toHaveLength(1);
    await click(0);
    expect(copyToClipboard).toHaveBeenLastCalledWith(href);
    const card = session.nextCard();
    await session.hover(fileLabelColumn);
    expect(await card).toContain("Second line");
    expect((await card).includes("First line")).toBe(href === url);
  }
});

async function actionFixture(onTestFinished: (cleanup: () => void) => void) {
  const session = await fragmentFixture(onTestFinished);
  session.show.mockRestore();
  const overlays = vi.spyOn(session.tui, "showOverlay");
  const open = vi.fn(() => expect(session.tui.hasOverlay()).toBe(false));
  session.emit.mockImplementation((channel, data) => {
    expect(channel).toBe("files:viewer-offer:v1");
    const request = data as { session: object; offer(value: unknown): void };
    expect(request.session).toBe(session.sessionManager);
    request.offer(null);
    request.offer(open);
    request.offer(() => {
      throw new Error("duplicate viewer");
    });
  });
  const editor = { render: () => ["draft"], invalidate() {} };
  session.tui.setFocus(editor);
  const menu = () => {
    const [component, options] = overlays.mock.calls.at(-1) ?? [];
    if (!component || typeof options?.width !== "number") throw new Error("Missing file actions");
    const width = options.width;
    const frame = () => component.render(width).map(stripTerminalSequences);
    return { component, options, frame };
  };
  return { ...session, overlays, open, editor, menu };
}

test("offers both actions for either icon cell and restores focus before opening", async ({ onTestFinished }) => {
  const f = await actionFixture(onTestFinished);
  const href = `${pathToFileURL(join(fixtureRoot, "Release Notes.md")).href}#L2`;
  f.draw(`[[[Notes]]](${href})`);
  for (const x of [0, 1]) {
    await click(x);
    expect(f.emit).toHaveBeenLastCalledWith("files:viewer-offer:v1", expect.objectContaining({ href }));
    const { component, options, frame } = f.menu();
    expect(options).toMatchObject({ col: 0, row: 1, width: 20 });
    expect(frame()).toEqual([
      "╭──────────────────╮",
      "│→ Copy path       │",
      "│  Open in window  │",
      "╰──────────────────╯",
    ]);
    expect(f.open).toHaveBeenCalledTimes(x);
    component.handleInput?.("\x1b[B");
    expect(frame()[2]).toContain("→ Open in window");
    component.handleInput?.("\x1b[A");
    expect(frame()[1]).toContain("→ Copy path");
    component.handleInput?.("\x1b[A");
    component.handleInput?.("\r");
    component.handleInput?.("\r");
    expect(f.tui.getFocusedComponent()).toBe(f.editor);
    expect(f.open).toHaveBeenCalledTimes(x + 1);
  }
  expect(copyToClipboard).not.toHaveBeenCalled();
});

test("keeps the menu above a bottom-right icon and fits both choices in a small terminal", async ({
  onTestFinished,
}) => {
  const f = await actionFixture(onTestFinished);
  f.columns.mockReturnValue(26);
  const [line] = f.draw("A long prefix [X](./x.md)");
  f.screen.mockReturnValue([...Array(23).fill(""), line]);
  await click(buttonColumn(line, "📄"), 23);
  expect(f.menu().options).toMatchObject({ row: 19, col: 6, width: 20 });
  f.menu().component.handleInput?.("\x1b");
  expect(f.tui.getFocusedComponent()).toBe(f.editor);
  f.columns.mockReturnValue(18);
  f.rows.mockReturnValue(3);
  f.draw("[X](./x.md)");
  await click(1);
  expect(f.menu().frame()).toEqual(["→ Copy path       ", "  Open in window  "]);
  f.menu().component.handleInput?.("\x1b");
  f.rows.mockReturnValue(2);
  await click(0);
  f.columns.mockReturnValue(17);
  f.rows.mockReturnValue(8);
  await click(0);
  expect(f.flash).toHaveBeenCalledTimes(2);
  expect(f.tui.hasOverlay()).toBe(false);
  expect(f.open).not.toHaveBeenCalled();
  expect(copyToClipboard).not.toHaveBeenCalled();
});

test.for(["outside", "wheel", "resize", "replace", "shutdown", "other overlay"])(
  "cancels the file action menu without a stale action on %s",
  async (reason, { onTestFinished }) => {
    const f = await actionFixture(onTestFinished);
    f.draw("[X](./x.md)");
    await click(0);
    const { component, frame } = f.menu();
    frame();
    let other: OverlayHandle | undefined;
    if (reason === "outside") await click(21, 2);
    if (reason === "wheel") process.stdin.emit("data", "\x1b[<64;2;3M");
    if (reason === "resize") f.columns.mockReturnValue(65);
    if (reason === "replace") f.draw("[Y](./y.md)");
    if (reason === "shutdown") await f.stop();
    if (reason === "other overlay") other = f.tui.showOverlay({ render: () => ["other"], invalidate() {} });
    f.renderWidget(80);
    await Promise.resolve();
    expect(f.tui.hasOverlay()).toBe(Boolean(other));
    if (other) expect(other.isFocused()).toBe(true);
    other?.hide();
    expect(f.tui.getFocusedComponent()).toBe(f.editor);
    component.handleInput?.("\r");
    expect(f.open).not.toHaveBeenCalled();
    expect(copyToClipboard).not.toHaveBeenCalled();
  },
);

test("ignores late offers and skips the viewer protocol for images", async ({ onTestFinished }) => {
  const f = await fragmentFixture(onTestFinished);
  const open = vi.fn();
  f.emit.mockImplementation((_channel, data) => {
    const request = data as { offer(open: () => void): void };
    queueMicrotask(() => request.offer(open));
  });
  for (const href of ["./Release%20Notes.md#L2", "./image.png"]) {
    f.draw(`[X](${href})`);
    await click(0);
    expect(copyToClipboard).toHaveBeenLastCalledWith(href);
  }
  expect(f.emit).toHaveBeenCalledOnce();
  expect(f.show).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

const destination = "./Release%20Notes.md#L2-L4";
const fileLink = `[Notes](${destination})`;

async function nativeFixture(
  onTestFinished: (cleanup: () => void) => void,
  { source = `已完成修正計畫：${fileLink}`, width = 40, copyOnSelect = true, scroll = 0 } = {},
) {
  onTestFinished(stubRawInput());
  const input = new StdinBuffer();
  const noop = () => {};
  const terminal: Terminal = {
    columns: width,
    rows: 10,
    kittyProtocolActive: false,
    start(listener) {
      input.on("data", listener);
    },
    stop: () => input.destroy(),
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
  const openUrl = vi.fn();
  const nativeCopy = vi.fn(async (_text: string) => true);
  const tui = new TuiAltScreen(terminal, false, undefined, { openUrl, copyOnSelect, copySelection: nativeCopy });
  const session = await startInlineSession(extension, fixtureRoot, tui);
  onTestFinished(session.stop);
  const flash = vi.spyOn(tui, "flash").mockImplementation(() => {});
  const overlays = vi.spyOn(tui, "showOverlay");
  const markdown = new Markdown(source, 0, 0, getMarkdownTheme(), undefined, {
    transform: (text, columns) => session.render(text, "assistant", columns),
  });
  tui.setLayoutRoot(new ScrollView(markdown, { primary: true }));
  tui.start();
  onTestFinished(() => tui.stop());
  tui.renderNow(true);
  if (scroll) {
    tui.scrollBy(scroll);
    tui.renderNow();
  }
  const icons = tui.getScreenLines().flatMap((row, y) => {
    const text = stripTerminalSequences(row);
    return Array.from(text.matchAll(/📄/gu), ({ index }) => ({ x: visibleWidth(text.slice(0, index)), y }));
  });
  function report(type: "down" | "up" | "drag" | "move" | "wheel", offset = 0, icon = 0) {
    const { x, y } = icons[icon];
    const button = { down: 0, up: 0, drag: 32, move: 35, wheel: 65 }[type];
    return `\x1b[<${button};${x + offset + 1};${y + 1}${type === "up" ? "m" : "M"}`;
  }
  function send(chunk: string) {
    input.process(chunk);
    process.stdin.emit("data", chunk);
  }
  return { ...session, tui, markdown, flash, overlays, nativeCopy, openUrl, icons, report, send };
}

test.for([
  { name: "left", from: 0, to: 0 },
  { name: "right", from: 1, to: 1 },
  { name: "left to right", from: 0, to: 1 },
  { name: "right to left", from: 1, to: 0 },
  { name: "motion on the same cell", from: 0, drag: 0, to: 0 },
  { name: "motion across cells", from: 0, drag: 1, to: 1 },
  { name: "motion back to the first cell", from: 0, drag: 1, to: 0 },
  { name: "manual selection copy", from: 1, drag: 0, to: 0, copyOnSelect: false },
  { name: "batched motion after release", from: 0, to: 0, move: "batched" },
  { name: "separate motion after release", from: 0, to: 0, move: "separate" },
])("copies only the file destination: $name", async ({ from, to, drag, move, copyOnSelect }, { onTestFinished }) => {
  const f = await nativeFixture(onTestFinished, { copyOnSelect });
  const { report, send } = f;
  const click = report("down", from) + (drag === undefined ? "" : report("drag", drag)) + report("up", to);
  send(click + (move === "batched" ? report("move", to) : ""));
  await Promise.resolve();
  if (move === "separate") send(report("move", to));
  await Promise.resolve();
  expect(f.nativeCopy).not.toHaveBeenCalled();
  expect(f.tui.hasActiveSelection()).toBe(false);
  expect(f.openUrl).not.toHaveBeenCalled();
  expect(f.overlays).not.toHaveBeenCalled();
  expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith(destination);
  expect(f.flash).toHaveBeenCalledExactlyOnceWith("Copied!");
});

test.for([
  { edge: "top", scroll: 2, row: 0 },
  { edge: "bottom", scroll: 1, row: 9 },
])("does not auto-scroll within a file icon at the $edge edge", async ({ scroll, row }, { onTestFinished }) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const f = await nativeFixture(onTestFinished, { source: Array(20).fill(fileLink).join("\n\n"), scroll });
  const icon = f.icons.findIndex(({ y }) => y === row);
  f.send(f.report("down", 0, icon) + f.report("drag", 1, icon));
  vi.advanceTimersByTime(60);
  f.send(f.report("up", 1, icon));
  await Promise.resolve();
  expect(f.tui.viewportTop).toBe(scroll);
  expect(f.nativeCopy).not.toHaveBeenCalled();
  expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith(destination);
});

test("lets Pi auto-scroll when a drag leaves the file icon", async ({ onTestFinished }) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const f = await nativeFixture(onTestFinished, { source: Array(20).fill(fileLink).join("\n\n"), scroll: 2 });
  f.send(f.report("down") + f.report("drag", 1) + f.report("drag", fileLabelColumn));
  vi.advanceTimersByTime(60);
  f.send(f.report("up", fileLabelColumn));
  await Promise.resolve();
  expect(f.tui.viewportTop).toBe(1);
  expect(f.nativeCopy).toHaveBeenCalledOnce();
  expect(copyToClipboard).not.toHaveBeenCalled();
});

test.for([0, 1])(
  "copies from cell %i of a wrapped adjacent icon but leaves its label to Pi",
  async (cell, { onTestFinished }) => {
    const f = await nativeFixture(onTestFinished, { source: `[第一份](a)${fileLink}`, width: 10 });
    expect(f.icons[1].y).toBeGreaterThan(f.icons[0].y);
    for (const offset of [visibleWidth("📄"), fileLabelColumn, cell]) {
      f.send(f.report("down", offset, 1) + f.report("up", offset, 1));
      await Promise.resolve();
      if (offset !== cell) expect(copyToClipboard).not.toHaveBeenCalled();
    }
    expect(f.openUrl).toHaveBeenCalledExactlyOnceWith(pathToFileURL(join(fixtureRoot, "Release Notes.md")).href);
    expect(f.nativeCopy).not.toHaveBeenCalled();
    expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith(destination);
  },
);

test.for([true, false])(
  "keeps a real drag from the icon native (copy on select: %s)",
  async (copyOnSelect, { onTestFinished }) => {
    const f = await nativeFixture(onTestFinished, { copyOnSelect });
    const end = fileLabelColumn + 1;
    f.send(f.report("down") + f.report("drag", 1));
    f.send(f.report("drag", end) + f.report("up", end));
    await Promise.resolve();
    expect(f.tui.hasActiveSelection()).toBe(true);
    if (!copyOnSelect) {
      expect(f.nativeCopy).not.toHaveBeenCalled();
      await f.tui.copyActiveSelectionToClipboard();
    }
    expect(f.nativeCopy).toHaveBeenCalledExactlyOnceWith("📄\u00a0No");
    expect(copyToClipboard).not.toHaveBeenCalled();
    expect(f.openUrl).not.toHaveBeenCalled();
  },
);

test.for(["label", "other icon", "other icon and back"])(
  "cannot revive a file click after moving to the %s",
  async (where, { onTestFinished }) => {
    const f = await nativeFixture(onTestFinished, { source: `${fileLink} ${fileLink}` });
    const other = where === "label" ? fileLabelColumn : f.icons[1].x - f.icons[0].x;
    f.send(f.report("down") + f.report("drag", other));
    f.send(f.report("up", where === "other icon" ? other : 0));
    await Promise.resolve();
    expect(copyToClipboard).not.toHaveBeenCalled();
    expect(f.emit).not.toHaveBeenCalled();
    if (where === "other icon") expect(f.nativeCopy).toHaveBeenCalledExactlyOnceWith("📄\u00a0Notes 📄");
  },
);

test("leaves unmarked file glyphs to native selection", async ({ onTestFinished }) => {
  const f = await nativeFixture(onTestFinished, { source: `📄 ${fileLink}` });
  f.send(f.report("down") + f.report("up", 1));
  await Promise.resolve();
  expect(f.nativeCopy).toHaveBeenCalledExactlyOnceWith("📄");
  expect(copyToClipboard).not.toHaveBeenCalled();
});

test("moves from a visible hover preview to a cross-cell file click", async ({ onTestFinished }) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(readExcerpt).mockResolvedValueOnce({ filename: "Release Notes.md", text: "Second", clipped: false });
  const f = await nativeFixture(onTestFinished);
  f.send(f.report("move", fileLabelColumn));
  await vi.advanceTimersByTimeAsync(250);
  expect(f.tui.hasOverlay()).toBe(true);
  f.send(f.report("move") + f.report("down") + f.report("up", 1));
  await Promise.resolve();
  expect(f.tui.hasOverlay()).toBe(false);
  expect(f.nativeCopy).not.toHaveBeenCalled();
  expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith(destination);
});

test.for(["wheel", "scroll", "resize", "session", "renderer", "overlay", "replacement", "new input"])(
  "abandons a file action on %s",
  async (reason, { onTestFinished }) => {
    const f = await nativeFixture(onTestFinished, { source: Array(20).fill(fileLink).join("\n\n") });
    f.send(f.report("down"));
    if (reason === "wheel") f.send(f.report("wheel"));
    if (reason === "scroll") {
      f.tui.scrollBy(2);
      f.tui.renderNow();
      expect(f.tui.viewportTop).toBe(2);
    }
    if (reason === "resize") Object.defineProperty(f.tui.terminal, "columns", { value: 39 });
    if (reason === "session") await f.startWidget();
    if (reason === "renderer") {
      const replacement = new TuiAltScreen(f.tui.terminal);
      Object.defineProperty(f.tui, "valueOf", { value: () => replacement });
    }
    f.send(f.report("up"));
    if (reason === "overlay") f.tui.showOverlay({ render: () => ["Other"], invalidate() {} });
    if (reason === "replacement") {
      f.markdown.setText("[Other](./other.md)");
      f.tui.renderNow();
    }
    if (reason === "new input") f.send(f.report("down", fileLabelColumn));
    await Promise.resolve();
    expect(copyToClipboard).not.toHaveBeenCalled();
    expect(f.emit).not.toHaveBeenCalled();
  },
);

test("does not dismiss another overlay or click the file behind it", async ({ onTestFinished }) => {
  const f = await nativeFixture(onTestFinished);
  const other = f.tui.showOverlay({ render: () => ["Other"], invalidate() {} });
  f.send(f.report("down") + f.report("up"));
  await Promise.resolve();
  expect(other.isFocused()).toBe(true);
  expect(f.emit).not.toHaveBeenCalled();
  expect(copyToClipboard).not.toHaveBeenCalled();
  other.hide();
});

test("opens one viewer menu for a cross-cell click with trailing motion", async ({ onTestFinished }) => {
  const f = await nativeFixture(onTestFinished);
  const open = vi.fn();
  f.emit.mockImplementation((_channel, data) => (data as { offer(viewer: () => void): void }).offer(open));
  f.send(f.report("down") + f.report("drag", 1) + f.report("up", 1) + f.report("move", fileLabelColumn));
  await Promise.resolve();
  expect(f.emit).toHaveBeenCalledExactlyOnceWith(
    "files:viewer-offer:v1",
    expect.objectContaining({ href: destination }),
  );
  expect(f.overlays).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  expect(f.nativeCopy).not.toHaveBeenCalled();
  expect(copyToClipboard).not.toHaveBeenCalled();
});

test("reports a rejected file write once without flashing success", async ({ onTestFinished }) => {
  const f = await nativeFixture(onTestFinished);
  vi.mocked(copyToClipboard).mockRejectedValueOnce(new Error("unavailable"));
  f.send(f.report("down") + f.report("up"));
  await Promise.resolve();
  await Promise.resolve();
  expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith(destination);
  expect(f.notify).toHaveBeenCalledExactlyOnceWith("Could not copy the file path.", "error");
  expect(f.flash).not.toHaveBeenCalled();
  expect(f.nativeCopy).not.toHaveBeenCalled();
});

test("marks tables and quotes alongside code and path buttons after session replacement", async ({
  onTestFinished,
}) => {
  const session = await fragmentFixture(onTestFinished);
  const source = "> Example\n\n| [Note](./notes.md#L2) | Price |\n| --- | --- |\n| Apple | 30 |\n\n```sh\necho ok\n```";
  const before = session.draw(source).join("\n");
  for (const type of ["quote", "table", "code", "path"]) expect(before).toContain(`pi-inline-${type}-`);
  await session.startWidget();
  const after = session.draw(source).join("\n");
  for (const type of ["quote", "table", "code", "path"]) expect(after).toContain(`pi-inline-${type}-`);
  expect(after.match(/id=pi-inline-table-[a-f0-9]{64}/)?.[0]).not.toBe(
    before.match(/id=pi-inline-table-[a-f0-9]{64}/)?.[0],
  );
});

test("keeps copy icons inactive outside fullscreen or while streaming", async ({ onTestFinished }) => {
  const regular = await startInlineSession(extension, fixtureRoot);
  onTestFinished(regular.stop);
  const session = await fragmentFixture(onTestFinished);
  const source = "[A](./a.md) [P](./p.png) [[[A]]](./a.md) [[note]]";
  const visible = "📄\u00a0A 🖼️\u00a0P \uE0B6\u00a0A\u00a0\uE0B4 \uE0B6\u00a0note\u00a0\uE0B4";
  const [regularLine] = new Markdown(regular.render(source), 0, 0, getMarkdownTheme()).render(80);
  const [streaming] = session.draw(source, true);
  for (const line of [regularLine, streaming]) {
    expect(stripTerminalSequences(line).trimEnd()).toBe(visible);
    expect(line).not.toContain("pi-inline-path-");
  }
  await click(0);
  expect(copyToClipboard).not.toHaveBeenCalled();
});

test("only marks a path copy icon when it fits", async ({ onTestFinished }) => {
  const session = await fragmentFixture(onTestFinished);
  const source = "[A](./a.md)";
  expect(session.render(source, "user", 1)).not.toContain("pi-inline-path-");
  session.columns.mockReturnValue(2);
  const [icon, label] = session.draw(source);
  expect(stripTerminalSequences(icon)).toBe("📄");
  expect(stripTerminalSequences(label).trim()).toBe("A");
  await click(1);
  expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith("./a.md");
});

test.for([
  ["Before link ", 0],
  ["1234567890123456789 ", 1],
] as const)("keeps the wrapped copy icon with its label after %j", async ([intro, row], { onTestFinished }) => {
  const session = await fragmentFixture(onTestFinished);
  setCapabilityOverrides({ hyperlinks: false });
  onTestFinished(() => setCapabilityOverrides({ hyperlinks: true }));
  session.columns.mockReturnValue(24);
  const rows = session.draw(`${intro}[${"Long ".repeat(6)}label](./file.md)`);
  expect(rows.length).toBeGreaterThan(1);
  const beforeIcon = row === 0 ? intro : "";
  expect(stripTerminalSequences(rows[row])).toContain(`${beforeIcon}📄\u00a0Long`);
  expect(rows.filter((line) => line.includes("pi-inline-path-"))).toEqual([rows[row]]);
  await click(visibleWidth(beforeIcon) + 1, row);
  expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith("./file.md");
});

test.for(["d", "d.png"])(
  "keeps both icon cells active when adjacent links wrap before %s",
  async (href, { onTestFinished }) => {
    const session = await fragmentFixture(onTestFinished);
    const source = `[a](b)[c](${href})`;
    for (const [width, x, y] of [
      [4, 0, 1],
      [5, 0, 1],
      [8, 4, 0],
    ]) {
      session.columns.mockReturnValue(width);
      const rows = session.draw(source);
      expect(getOsc8LinkAtColumn(rows[y], x + fileLabelColumn)).toBe(href);
      await click(0);
      for (const col of [x, x + 1, x + 2, x + fileLabelColumn]) await click(col, y);
      expect(vi.mocked(copyToClipboard).mock.calls).toEqual([["b"], [href], [href]]);
      vi.mocked(copyToClipboard).mockClear();
    }
  },
);

test("cancels path copying on drag, a changed target, or session replacement", async ({ onTestFinished }) => {
  const session = await fragmentFixture(onTestFinished);
  const [line] = session.draw("[Note](./old.md)");
  const col = 0;
  mouse(col, 0, "press");
  mouse(col + fileLabelColumn, 0, "drag");
  mouse(col, 0, "release");
  mouse(col, 0, "press");
  session.draw("[Note](./new.md)");
  mouse(col, 0, "release");
  await session.startWidget();
  session.screen.mockReturnValue([line]);
  await click(col);
  expect(copyToClipboard).not.toHaveBeenCalled();
});

test("opens one README while hovering adjacent, wrapped, and restored links to different excerpts", async ({
  onTestFinished,
}) => {
  const path = join(fixtureRoot, "README.md");
  await writeFile(
    path,
    ["# Fixture heading", ...Array.from({ length: 19 }, (_, i) => `Source line ${i + 2}`)].join("\n"),
  );
  const session = await fragmentFixture(onTestFinished);
  const fifth = "[Fifth](./README.md#L5)";
  const twentieth = "[Twentieth](./README.md#L20)";
  const heading = "[Heading](./README.md#快速開始)";
  const history = Object.freeze({ role: "assistant", content: `${fifth}${twentieth}${heading}` });
  await session.setWikilinks(true);
  const indexed = Promise.withResolvers<void>();
  session.requestRender.mockImplementationOnce(() => indexed.resolve());
  session.draw("[[./README.md]]");
  await indexed.promise;
  const [wikiLink] = session.draw("[[./README.md]]");
  expect(getOsc8LinkAtColumn(wikiLink, 0)).toBe(pathToFileURL(path).href);
  expect(wikiLink).not.toContain("pi-inline-path-");

  const renderHistory = () => session.draw(history.content);
  const [row] = renderHistory();
  const params = osc8Params(row);
  expect(params).toHaveLength(3);
  expect(new Set(params).size).toBe(3);
  expect(osc8Params(renderHistory()[0])).toEqual(params);
  for (const [col, included, excluded] of [
    [fileLabelColumn, "Source line 5", "Source line 20"],
    [visibleWidth("📄\u00a0Fifth") + fileLabelColumn, "Source line 20", "Source line 5"],
    [visibleWidth("📄\u00a0Fifth📄\u00a0Twentieth") + fileLabelColumn, "Fixture heading", "README.md#L"],
  ] as const) {
    expect(getOsc8LinkAtColumn(row, col)).toBe(pathToFileURL(path).href);
    const card = session.nextCard();
    await session.hover(col);
    expect(await card).toContain(included);
    expect(await card).not.toContain(excluded);
  }
  session.columns.mockReturnValue(24);
  const wrapped = session.draw(`[${"Long ".repeat(8)}label](./README.md#L5)`);
  expect(wrapped.length).toBeGreaterThan(1);
  expect(osc8Params(wrapped[1])).toEqual([params[0]]);
  expect(getOsc8LinkAtColumn(wrapped[1], 0)).toBe(pathToFileURL(path).href);
  session.renderWidget(24);
  await Promise.resolve();
  expect(session.hide).toHaveBeenCalledTimes(3);
  const wrappedCard = session.nextCard();
  await session.hover(0, 1);
  expect(await wrappedCard).toContain("Source line 5");

  await session.startWidget();
  expect(session.hide).toHaveBeenCalledTimes(4);
  expect(osc8Params(renderHistory()[0])[0]).not.toBe(params[0]);
  const restoredCard = session.nextCard();
  await session.hover(fileLabelColumn);
  expect(await restoredCard).toContain("Source line 5");
  expect(history.content).toBe(`${fifth}${twentieth}${heading}`);
});

test.for(["pointer move", "screen change", "shutdown", "replacement", "invalidate failure", "mount failure"] as const)(
  "does not publish a delayed anchored preview after %s",
  async (action, { onTestFinished }) => {
    const session = await fragmentFixture(onTestFinished);
    const fifth = "[Fifth](./README.md#L5)";
    const twentieth = "[Twentieth](./README.md#L20)";
    const [row] = session.draw(fifth + twentieth);
    const read = vi.mocked(readExcerpt).mockClear();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof readExcerpt>>>();
    read.mockReturnValueOnce(pending.promise);
    onTestFinished(() => pending.resolve(undefined));
    await session.hover(fileLabelColumn);
    const [[, , signal]] = read.mock.calls;
    expect(signal.aborted).toBe(false);

    if (action === "pointer move") {
      process.stdin.emit("data", `\x1b[<35;${visibleWidth("📄\u00a0Fifth") + 1};1M`);
    } else if (action === "screen change") {
      session.draw(twentieth);
    } else if (action === "shutdown") {
      await session.stop();
    } else if (action === "replacement") {
      await session.startWidget();
      session.screen.mockReturnValue([row]);
      await session.hover(fileLabelColumn);
      expect(read).toHaveBeenCalledOnce();
    } else {
      const listeners = process.stdin.listenerCount("data");
      const fail = () => {
        session.draw(twentieth);
        throw new Error("Cannot initialize the screen");
      };
      if (action === "invalidate failure") {
        session.invalidate.mockImplementationOnce(fail);
      } else {
        const mount = session.setWidget.getMockImplementation();
        session.setWidget.mockImplementation((...args) => {
          mount?.(...args);
          if (args[1]) fail();
        });
      }
      await expect(session.startWidget()).rejects.toThrow("Cannot initialize the screen");
      expect(session.setWidget).toHaveBeenLastCalledWith("pi-inline-markup.preview", undefined);
      expect(process.stdin.listenerCount("data")).toBe(listeners - 1);
      expect(session.render(twentieth)).toBe(twentieth);
      await session.hover(fileLabelColumn);
      expect(read).toHaveBeenCalledOnce();
    }
    if (action !== "screen change") expect(signal.aborted).toBe(true);
    pending.resolve({ filename: "README.md", text: "Stale content", clipped: false });
    await pending.promise;
    expect(signal.aborted).toBe(true);
    expect(session.show).not.toHaveBeenCalled();
  },
);

test("rejects unmarked or mismatched file URLs and leaves non-TUI Markdown alone", async ({ onTestFinished }) => {
  const session = await fragmentFixture(onTestFinished);
  const source = "[Fifth](./README.md#L5)";
  const [row] = session.draw(source);
  const [params] = osc8Params(row);
  const url = pathToFileURL(join(fixtureRoot, "README.md")).href;
  expect(params).toBeDefined();
  const read = vi.mocked(readExcerpt).mockClear();
  for (const invalid of [
    row.replace(params, ""),
    row.replace(params, `${params}fake`),
    row.replace(url, `${url}?changed`),
    row.replace(url, "./README.md#L5"),
  ]) {
    session.screen.mockReturnValue([invalid]);
    await session.hover(fileLabelColumn);
  }
  setCapabilityOverrides({ hyperlinks: false });
  onTestFinished(() => setCapabilityOverrides({ hyperlinks: true }));
  const [plain] = session.draw(source);
  expect(getOsc8LinkAtColumn(plain, fileLabelColumn)).toBeUndefined();
  expect(osc8Params(plain)).toEqual([]);
  await session.hover(fileLabelColumn);
  expect(read).not.toHaveBeenCalled();
  for (const mode of ["rpc", "print", "json"] as const) {
    await session.startWidget(mode);
    expect(session.render(source)).toBe(source);
  }
});
