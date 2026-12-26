import assert from "node:assert/strict";
import {
  CURSOR_MARKER,
  getKeybindings,
  isKittyProtocolActive,
  KeybindingsManager,
  type KeyId,
  matchesKey,
  setKeybindings,
  setKittyProtocolActive,
  TUI_KEYBINDINGS,
  TuiAltScreen,
  TuiMainScreen,
  type TuiMouseEvent,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { FullscreenTerminal } from "@narumitw/pi-tui-kit/testing";
import { afterEach, test, vi } from "vitest";
import { NotePicker, resolveNoteDeleteKey } from "../src/note-picker.js";
import type { MarkdownEntry } from "../src/storage.js";

const initialKittyProtocol = isKittyProtocolActive();

afterEach(() => {
  vi.useRealTimers();
  setKittyProtocolActive(initialKittyProtocol);
});

function note(relativePath: string, size = 10): MarkdownEntry {
  return { relativePath, displayPath: relativePath, size };
}

function keybindings(overrides: Record<string, readonly string[]> = {}) {
  const defaults: Record<string, readonly string[]> = {
    "tui.select.up": ["up"],
    "tui.select.down": ["down"],
    "tui.select.pageUp": ["pageUp"],
    "tui.select.pageDown": ["pageDown"],
    "tui.select.confirm": ["enter"],
    "tui.select.cancel": ["escape", "ctrl+c"],
    "tui.input.submit": ["enter"],
    "tui.input.tab": ["tab"],
    "tui.editor.deleteCharBackward": ["backspace"],
    "tui.editor.deleteCharForward": ["delete", "ctrl+d"],
    "tui.editor.deleteWordBackward": ["ctrl+w"],
    "app.session.delete": ["ctrl+d"],
    ...overrides,
  };
  return {
    matches(data: string, binding: string) {
      return (defaults[binding] ?? []).some((key) => matchesKey(data, key as KeyId));
    },
    getKeys(binding: string) {
      return [...(defaults[binding] ?? [])] as KeyId[];
    },
  };
}

function createPicker(
  notes: readonly MarkdownEntry[],
  options: {
    bindings?: Record<string, readonly string[]>;
    rows?: number;
    query?: string;
    modifyOtherKeysActive?: boolean;
  } = {},
) {
  let result: unknown;
  let renders = 0;
  const terminal = { rows: options.rows ?? 24, modifyOtherKeysActive: options.modifyOtherKeysActive };
  const picker = new NotePicker({
    tui: {
      terminal,
      requestRender: () => {
        renders += 1;
      },
    } as never,
    theme: {
      fg: (_color: string, text: string) => text,
      bg: (_color: string, text: string) => text,
      bold: (text: string) => text,
    } as never,
    keybindings: keybindings(options.bindings) as never,
    notes,
    initialQuery: options.query,
    complete: (value) => {
      result = value;
    },
  });
  return { picker, terminal, result: () => result, renders: () => renders };
}

function renderPicker(picker: NotePicker, width = 100) {
  const lines = picker.render(width);
  function row(text: string) {
    const index = lines.findIndex((line) => line.includes(text));
    assert.notEqual(index, -1, `Missing row: ${text}`);
    return index;
  }
  function mouse(type: TuiMouseEvent["type"], y: number, x = 3) {
    return picker.handleMouse({
      type,
      button: type === "wheel" ? "none" : "left",
      wheelDelta: type === "wheel" ? 1 : undefined,
      x,
      y,
      screenX: x,
      screenY: y,
      width,
      height: lines.length,
      shift: false,
      alt: false,
      ctrl: false,
    });
  }
  return { lines, row, mouse };
}

test("renders a width-safe note picker with effective open, delete, Back, and hard-close hints", () => {
  const unsafe = note("unsafe\u001b]52;c;QQ==\u0007\u202e.md", 42);
  unsafe.displayPath = "unsafe.md";
  const { picker } = createPicker([unsafe]);

  for (const width of [1, 8, 24, 80]) {
    const frame = picker.render(width);
    assert.ok(frame.every((line) => visibleWidth(line) <= width));
  }
  const rendered = picker.render(80).join("\n");
  assert.match(rendered, /Open a note/u);
  assert.match(rendered, /ctrl\+d delete/iu);
  assert.match(rendered, /enter open/iu);
  assert.match(rendered, /esc back/iu);
  assert.match(rendered, /ctrl\+c close/iu);
  assert.equal(rendered.includes("\u001b]"), false);
  assert.equal(rendered.includes("\u202e"), false);
});

test("hints omit keys consumed by earlier hard-cancel and navigation handlers", () => {
  const { picker } = createPicker([note("one.md"), note("two.md")], {
    bindings: {
      "tui.select.up": ["ctrl+c", "f6"],
      "tui.select.down": ["escape", "f7"],
      "tui.select.confirm": ["ctrl+c", "escape", "f6", "pageUp", "home", "ctrl+alt+[", "f8"],
    },
  });

  const rendered = picker.render(120).join("\n");
  assert.match(rendered, /f6\/f7 navigate • f8 open • ctrl\+d delete • esc back • ctrl\+c close/u);
});

test("hint collisions follow legacy and disambiguated terminal modes", () => {
  const bindings = {
    "tui.select.up": ["alt+left"],
    "tui.select.down": [],
    "tui.select.confirm": ["alt+b", "f8"],
  };

  setKittyProtocolActive(false);
  const legacy = createPicker([note("one.md")], { bindings });
  assert.match(legacy.picker.render(120).join("\n"), /f8 open/iu);
  assert.doesNotMatch(legacy.picker.render(120).join("\n"), /alt\+b\/f8 open/iu);

  setKittyProtocolActive(true);
  const kitty = createPicker([note("one.md")], { bindings });
  assert.match(kitty.picker.render(120).join("\n"), /alt\+b\/f8 open/iu);

  setKittyProtocolActive(false);
  const modifyOtherKeys = createPicker([note("one.md")], { bindings, modifyOtherKeysActive: true });
  assert.match(modifyOtherKeys.picker.render(120).join("\n"), /alt\+b\/f8 open/iu);
});

test("search keeps printable remapped delete keys editable and uses the first non-conflicting fallback", () => {
  const notes = Array.from({ length: 9 }, (_, index) => note(`x-note-${index}.md`, index));
  const { picker, result } = createPicker(notes, {
    bindings: { "app.session.delete": ["x", "ctrl+x"] },
  });
  picker.focused = true;
  assert.equal(picker.render(100).join("\n").includes(CURSOR_MARKER), true);
  assert.match(picker.render(100).join("\n"), /ctrl\+x delete/iu);

  picker.handleInput("x");
  assert.equal(result(), undefined);
  assert.match(picker.render(100).join("\n"), /Search: .*x/u);
  picker.handleInput("\u0018");
  assert.deepEqual(result(), {
    kind: "delete",
    notePath: "x-note-0.md",
    nextSelectedPath: "x-note-1.md",
    query: "x",
  });
});

test("restored search query places the fresh cursor at the conventional end", () => {
  const notes = Array.from({ length: 9 }, (_, index) => note(`xnotex-${index}.md`, index));
  const { picker, result } = createPicker(notes, { query: "note" });
  picker.focused = true;

  picker.handleInput("x");
  picker.handleInput("\u0003");

  assert.deepEqual(result(), { kind: "close", selectedPath: "xnotex-0.md", query: "notex" });
});

test("Home and End edit the active search query instead of moving the note selection", () => {
  const notes = Array.from({ length: 9 }, (_, index) => note(`alpha-${index}.md`, index));
  const { picker, result } = createPicker(notes, { query: "lph" });
  picker.focused = true;

  picker.handleInput("\u001b[H");
  picker.handleInput("a");
  picker.handleInput("\u001b[F");
  picker.handleInput("a");
  picker.handleInput("\u0003");

  assert.deepEqual(result(), { kind: "close", selectedPath: "alpha-0.md", query: "alpha" });
});

test.each([
  {
    name: "Home",
    deleteKey: "home",
    editorBinding: "tui.editor.cursorLineStart",
    editorKey: "f6",
    data: "\u001b[H",
  },
  {
    name: "End",
    deleteKey: "end",
    editorBinding: "tui.editor.cursorLineEnd",
    editorKey: "f7",
    data: "\u001b[F",
  },
])("uses remapped $name as delete while search is active", ({ deleteKey, editorBinding, editorKey, data }) => {
  const notes = Array.from({ length: 9 }, (_, index) => note(`note-${index}.md`));
  const { picker, result } = createPicker(notes, {
    bindings: {
      "app.session.delete": [deleteKey],
      [editorBinding]: [editorKey],
    },
  });

  assert.match(picker.render(100).join("\n"), new RegExp(`${deleteKey} delete`, "iu"));
  picker.handleInput(data);
  assert.deepEqual(result(), {
    kind: "delete",
    notePath: "note-0.md",
    nextSelectedPath: "note-1.md",
    query: "",
  });
});

test.each([
  {
    name: "Backspace",
    deleteKey: "backspace",
    editorBinding: "tui.editor.deleteCharBackward",
    data: "\u007f",
  },
  {
    name: "Ctrl+W",
    deleteKey: "ctrl+w",
    editorBinding: "tui.editor.deleteWordBackward",
    data: "\u0017",
  },
])("uses inactive $name editor binding to delete when search is hidden", ({ deleteKey, editorBinding, data }) => {
  const { picker, result } = createPicker([note("one.md"), note("two.md")], {
    bindings: {
      "app.session.delete": [deleteKey],
      [editorBinding]: [deleteKey],
    },
  });

  assert.match(picker.render(100).join("\n"), new RegExp(`${deleteKey.replace("+", "\\+")} delete`, "iu"));
  picker.handleInput(data);
  assert.deepEqual(result(), { kind: "delete", notePath: "one.md", nextSelectedPath: "two.md", query: "" });
});

test.each([24, 9])("selects a visible note without search at %i rows", (rows) => {
  const { picker, result } = createPicker([note("one.md"), note("two.md"), note("three.md")], { rows });
  const { row, mouse } = renderPicker(picker);
  const y = row("two.md");
  assert.deepEqual(mouse("press", y), { handled: true, focus: true, render: true });
  mouse("release", y);
  assert.deepEqual(mouse("click", y), { handled: true });
  assert.deepEqual(result(), { kind: "open", notePath: "two.md", query: "" });
});

test("compact selection redraws keep the pressed note under the pointer", () => {
  const { picker, result } = createPicker(
    ["a.md", "b.md", "c.md", "d.md"].map((path) => note(path)),
    { rows: 10 },
  );
  const frame = renderPicker(picker);
  const row = frame.row("c.md");
  assert.doesNotMatch(frame.lines.join("\n"), /d\.md/u);
  frame.mouse("press", row);
  const selected = renderPicker(picker);
  assert.match(selected.lines[row], /→ c\.md/u);
  selected.mouse("release", row);
  renderPicker(picker).mouse("click", row);
  assert.deepEqual(result(), { kind: "open", notePath: "c.md", query: "" });
});

test("a standalone click opens the visible note in a one-row frame", () => {
  const { picker, result } = createPicker([note("one.md"), note("two.md")], { rows: 4 });
  picker.handleInput("\u001b[B");
  const { lines, mouse } = renderPicker(picker);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /two.md/u);
  mouse("click", 0);
  assert.deepEqual(result(), { kind: "open", notePath: "two.md", query: "" });
});

test("compact scrolling opens the raw path behind identical truncated labels", () => {
  const notes = Array.from({ length: 15 }, (_, index) => ({
    ...note(`raw-\u202e${index}.md`),
    displayPath: `${"界".repeat(50)}-${index}.md`,
  }));
  const { picker, result } = createPicker(notes, { rows: 12 });
  picker.handleInput("\u001b[6~");
  const page = renderPicker(picker);
  assert.deepEqual(page.mouse("wheel", page.row("→")), { handled: true, render: true });
  const { lines, row, mouse } = renderPicker(picker);
  const y = row("→") - 1;
  assert.match(lines[y], /界.*…/u);
  assert.equal(lines[y], lines[y - 1]);
  mouse("press", y);
  picker.render(100);
  mouse("release", y);
  mouse("click", y);
  assert.deepEqual(result(), { kind: "open", notePath: notes[3].relativePath, query: "" });
});

test.each([24, 10, 4])("routes only the visible search input and keeps keyboard navigation at %i rows", (rows) => {
  const notes = Array.from({ length: 9 }, (_, index) => note(`abcXef-${index}.md`));
  const { picker, result } = createPicker(notes, { rows, query: "abcdef" });
  picker.focused = true;
  const { lines, row, mouse } = renderPicker(picker);
  const y = row("Search:");
  assert.ok(lines[y].includes(CURSOR_MARKER));
  if (rows > 4) assert.match(lines.join("\n"), /No matching notes/u);
  for (const index of lines.keys()) {
    assert.equal(mouse("press", index), undefined);
    assert.equal(mouse("click", index), undefined);
  }
  assert.deepEqual(mouse("press", y, 14), { handled: true, focus: true });
  picker.handleInput("\u007f");
  picker.handleInput("X");
  picker.handleInput("\u001b[B");
  assert.ok(picker.render(100).join("\n").includes(CURSOR_MARKER));
  picker.handleInput("\r");
  assert.deepEqual(result(), { kind: "open", notePath: "abcXef-1.md", query: "abcXef" });
});

const searchableNotes = Array.from({ length: 9 }, (_, index) => note(`note-${index}.md`));

test("zero width, prefix-only rows and out-of-bounds cells are not mouse targets", () => {
  const { picker, result } = createPicker(searchableNotes);
  const frame = renderPicker(picker);
  const y = frame.row("note-0.md");
  assert.equal(frame.mouse("click", y, 100), undefined);
  assert.equal(frame.mouse("click", y, -1), undefined);
  assert.deepEqual(picker.render(0), []);
  assert.equal(frame.mouse("click", y), undefined);
  const prefix = renderPicker(picker, 2);
  assert.equal(prefix.mouse("click", prefix.row("→"), 0), undefined);
  const narrow = renderPicker(picker, 10);
  assert.equal(narrow.mouse("press", narrow.row("Search:"), 9), undefined);
  picker.handleInput("\r");
  assert.deepEqual(result(), { kind: "open", notePath: "note-0.md", query: "" });
});

for (const rerender of [false, true]) {
  test.each([
    { rows: 12, target: "note-2.md", replacement: "note-0.md" },
    { rows: 12, target: "(1/9)", replacement: "note-1.md" },
    { rows: 24, target: "Search:", replacement: "note-0.md" },
  ])(`resize after pressing $target (rerender: ${rerender})`, ({ rows, target, replacement }) => {
    const { picker, terminal, result } = createPicker(searchableNotes, { rows });
    const frame = renderPicker(picker);
    const y = frame.row(target);
    frame.mouse("press", y, 12);
    terminal.rows = rows === 12 ? 24 : 12;
    const current = rerender ? renderPicker(picker) : frame;
    if (rerender) assert.ok(current.lines[y].includes(replacement));
    current.mouse("release", y, 12);
    current.mouse("click", y, 12);
    const shouldOpen = target === "note-2.md" && !rerender;
    assert.deepEqual(result(), shouldOpen ? { kind: "open", notePath: target, query: "" } : undefined);
  });

  test(`a fragmented paste cannot redirect a pending click (rerender: ${rerender})`, () => {
    const { picker, result } = createPicker(searchableNotes);
    const { row, mouse } = renderPicker(picker);
    const y = row("note-0.md");
    mouse("press", y);
    picker.handleInput("\u001b[200~note-");
    picker.handleInput("7\u001b[201~");
    if (rerender) assert.match(picker.render(100)[y], /note-7.md/u);
    mouse("release", y);
    mouse("click", y);
    assert.equal(result(), undefined);
    picker.handleInput("\r");
    assert.deepEqual(result(), { kind: "open", notePath: "note-7.md", query: "note-7" });
  });
}

test("every split paste-marker boundary keeps controls out of delete and hard-close shortcuts", () => {
  const notes = Array.from({ length: 9 }, (_, index) => note(`note-${index}.md`));
  const pasteStart = "\u001b[200~";
  const pasteEnd = "\u001b[201~";

  for (let startSplit = 1; startSplit < pasteStart.length; startSplit += 1) {
    for (let endSplit = 1; endSplit < pasteEnd.length; endSplit += 1) {
      const { picker, result } = createPicker(notes);
      picker.handleInput(pasteStart.slice(0, startSplit));
      picker.handleInput(`${pasteStart.slice(startSplit)}note`);
      picker.handleInput("\u0004");
      picker.handleInput("\u0003");
      picker.handleInput(pasteEnd.slice(0, endSplit));
      picker.handleInput(pasteEnd.slice(endSplit));

      assert.equal(result(), undefined);
      assert.match(picker.render(100).join("\n"), /Search: .*note/u);

      picker.handleInput("\u0003");
      assert.equal((result() as { kind: string }).kind, "close");
    }
  }
});

test("sanitizes pasted search text before Input advances the cursor", () => {
  const notes = Array.from({ length: 9 }, (_, index) => note(`abcdXYZef-${index}.md`));
  const { picker, result } = createPicker(notes, { query: "abcdef" });
  picker.focused = true;
  const { row, mouse } = renderPicker(picker);
  assert.deepEqual(mouse("press", row("Search:"), 14), { handled: true, focus: true });

  picker.handleInput("\u001b[200~\u001b[31mXY\u001b[0m\u001b[201~");
  picker.handleInput("Z");
  picker.handleInput("\u0003");

  assert.deepEqual(result(), { kind: "close", selectedPath: "abcdXYZef-0.md", query: "abcdXYZef" });
});

test.each([
  {
    name: "plain IME text",
    data: "X\u202eY",
    expectedQuery: "abcdXYZef",
    kitty: false,
    modifyOtherKeys: false,
  },
  {
    name: "Kitty printable text",
    data: "\u001b[8238u",
    expectedQuery: "abcdZef",
    kitty: true,
    modifyOtherKeys: false,
  },
  {
    name: "modifyOtherKeys uppercase text",
    data: "\u001b[27;2;88~",
    expectedQuery: "abcdXZef",
    kitty: false,
    modifyOtherKeys: true,
  },
  {
    name: "modifyOtherKeys shifted punctuation",
    data: "\u001b[27;2;33~",
    expectedQuery: "abcd!Zef",
    kitty: false,
    modifyOtherKeys: true,
  },
])("sanitizes $name before Input advances the cursor", ({ data, expectedQuery, kitty, modifyOtherKeys }) => {
  setKittyProtocolActive(kitty);
  const notes = Array.from({ length: 9 }, (_, index) => note(`${expectedQuery}-${index}.md`));
  const { picker, result } = createPicker(notes, {
    query: "abcdef",
    modifyOtherKeysActive: modifyOtherKeys,
  });
  picker.focused = true;
  const { row, mouse } = renderPicker(picker);
  assert.deepEqual(mouse("press", row("Search:"), 14), { handled: true, focus: true });

  picker.handleInput(data);
  picker.handleInput("Z");
  picker.handleInput("\u0003");

  assert.deepEqual(result(), { kind: "close", selectedPath: `${expectedQuery}-0.md`, query: expectedQuery });
});

test("Escape returns Back and Ctrl+C remains a hard Close under remapped cancellation", () => {
  vi.useFakeTimers();
  const remapped = { "tui.select.cancel": ["ctrl+q"] };
  const back = createPicker([note("one.md")], { bindings: remapped });
  back.picker.handleInput("\u001b");
  assert.equal(back.result(), undefined);
  vi.runAllTimers();
  assert.deepEqual(back.result(), { kind: "back", selectedPath: "one.md" });

  const close = createPicker([note("one.md")], { bindings: remapped });
  close.picker.handleInput("\u0003");
  assert.deepEqual(close.result(), { kind: "close", selectedPath: "one.md" });
});

test("paste-prefix Node timers are unreferenced and canceled by paste completion and disposal", () => {
  const timeout = vi.spyOn(globalThis, "setTimeout");
  const clear = vi.spyOn(globalThis, "clearTimeout");
  const { picker, result } = createPicker([note("one.md")]);
  try {
    picker.handleInput("\u001b[");
    const first = timeout.mock.results.at(-1)?.value as NodeJS.Timeout | undefined;
    assert.ok(first);
    assert.equal(first.hasRef(), false);
    picker.handleInput("200~one\u001b[201~");
    assert.ok(clear.mock.calls.some(([handle]) => handle === first));
    assert.equal(result(), undefined);

    picker.handleInput("\u001b[");
    const second = timeout.mock.results.at(-1)?.value as NodeJS.Timeout | undefined;
    assert.ok(second);
    assert.notEqual(second, first);
    assert.equal(second.hasRef(), false);
    picker.dispose();
    picker.dispose();
    assert.equal(clear.mock.calls.filter(([handle]) => handle === second).length, 1);
    assert.equal(result(), undefined);
  } finally {
    picker.dispose();
    timeout.mockRestore();
    clear.mockRestore();
  }
});

test("disposing clears a buffered paste prefix without dispatching it", () => {
  vi.useFakeTimers();
  const { picker, result } = createPicker([note("one.md")]);

  picker.handleInput("\u001b");
  picker.dispose();
  vi.runAllTimers();

  assert.equal(result(), undefined);
});

const deleteKeyCases: readonly {
  name: string;
  deleteKeys: readonly string[];
  reserved: Record<string, readonly string[]>;
  search: boolean;
  expected: string;
}[] = [
  {
    name: "normalizes aliases before checking standard controls",
    deleteKeys: ["return", "f6"],
    reserved: { "tui.select.confirm": ["enter"] },
    search: false,
    expected: "f6",
  },
  {
    name: "normalizes modifier order before checking collisions",
    deleteKeys: ["shift+ctrl+p", "f7"],
    reserved: { "tui.select.up": ["ctrl+shift+p"] },
    search: false,
    expected: "f7",
  },
  {
    name: "skips invalid configured strings and retains literal-plus rejection",
    deleteKeys: ["meta+x", "ctrl+ctrl+x", "+", "ctrl++", "ctrl+", "\u0000f8", "f8"],
    reserved: {},
    search: false,
    expected: "f8",
  },
  {
    name: "retains legacy modifier order for protocol lookups",
    deleteKeys: ["CTRL+ALT+X"],
    reserved: {},
    search: false,
    expected: "alt+ctrl+x",
  },
  {
    name: "skips printable search collisions",
    deleteKeys: ["d", "shift+d", "ctrl+x"],
    reserved: {},
    search: true,
    expected: "ctrl+x",
  },
  {
    name: "reserves active editor bindings while searching",
    deleteKeys: ["backspace", "f9"],
    reserved: { "tui.editor.deleteCharBackward": ["backspace"] },
    search: true,
    expected: "f9",
  },
  {
    name: "reserves hard Escape even when configured cancellation is remapped",
    deleteKeys: ["escape", "f10"],
    reserved: { "tui.select.cancel": ["ctrl+q"] },
    search: false,
    expected: "f10",
  },
  {
    name: "reserves raw Home and End while search is hidden",
    deleteKeys: ["home", "end", "f11"],
    reserved: {
      "tui.select.up": [],
      "tui.select.down": [],
      "tui.select.pageUp": [],
      "tui.select.pageDown": [],
    },
    search: false,
    expected: "f11",
  },
  {
    name: "reserves raw newline while searching",
    deleteKeys: ["ctrl+j", "f11"],
    reserved: { "tui.input.submit": [], "tui.select.confirm": [] },
    search: true,
    expected: "f11",
  },
];

test.each(deleteKeyCases)("resolves delete key: $name", ({ deleteKeys, reserved, search, expected }) => {
  const keys = keybindings({ ...reserved, "app.session.delete": deleteKeys });
  assert.equal(resolveNoteDeleteKey(keys as never, search), expected);
});

test("Ctrl+J delete reservations distinguish legacy, disambiguated, and actively claimed input", () => {
  const notes = Array.from({ length: 9 }, (_, index) => note(`note-${index}.md`));
  const bindings = {
    "app.session.delete": ["ctrl+j", "f11"],
    "tui.input.submit": [],
    "tui.select.confirm": [],
  };
  const keys = keybindings(bindings);

  setKittyProtocolActive(false);
  assert.equal(resolveNoteDeleteKey(keys as never, true), "f11");

  setKittyProtocolActive(true);
  assert.equal(resolveNoteDeleteKey(keys as never, true), "ctrl+j");
  const kitty = createPicker(notes, { bindings });
  assert.match(kitty.picker.render(100).join("\n"), /ctrl\+j delete/iu);
  kitty.picker.handleInput("\u001b[106;5u");
  assert.deepEqual(kitty.result(), {
    kind: "delete",
    notePath: "note-0.md",
    nextSelectedPath: "note-1.md",
    query: "",
  });

  setKittyProtocolActive(false);
  const modifyOtherKeys = createPicker(notes, { bindings, modifyOtherKeysActive: true });
  assert.match(modifyOtherKeys.picker.render(100).join("\n"), /ctrl\+j delete/iu);
  modifyOtherKeys.picker.handleInput("\u001b[27;5;106~");
  assert.deepEqual(modifyOtherKeys.result(), {
    kind: "delete",
    notePath: "note-0.md",
    nextSelectedPath: "note-1.md",
    query: "",
  });

  const claimed = keybindings({ ...bindings, "tui.input.submit": ["ctrl+j"] });
  assert.equal(resolveNoteDeleteKey(claimed as never, true, { modifyOtherKeysActive: true } as never), "f11");
});

test("legacy, Kitty, and modifyOtherKeys modes resolve live matcher collisions independently", () => {
  const bindings = {
    "app.session.delete": ["alt+b", "f9"],
    "tui.editor.cursorWordLeft": ["alt+left"],
  };
  const keys = keybindings(bindings);

  setKittyProtocolActive(false);
  assert.equal(resolveNoteDeleteKey(keys as never, true), "f9");
  setKittyProtocolActive(true);
  assert.equal(resolveNoteDeleteKey(keys as never, true), "alt+b");

  setKittyProtocolActive(false);
  const notes = Array.from({ length: 9 }, (_, index) => note(`note-${index}.md`));
  const { picker, result } = createPicker(notes, { bindings, modifyOtherKeysActive: true });
  assert.match(picker.render(100).join("\n"), /alt\+b delete/iu);
  picker.handleInput("\u001b[27;3;98~");
  assert.deepEqual(result(), {
    kind: "delete",
    notePath: "note-0.md",
    nextSelectedPath: "note-1.md",
    query: "",
  });
});

test("paste-prefix routing rejects a split legacy delete encoding but retains its Kitty encoding", () => {
  const bindings = { "app.session.delete": ["ctrl+alt+[", "f12"] };
  const keys = keybindings(bindings);

  setKittyProtocolActive(false);
  assert.equal(resolveNoteDeleteKey(keys as never, false), "f12");
  const { picker, result } = createPicker([note("one.md"), note("two.md")], { bindings });
  assert.match(picker.render(100).join("\n"), /f12 delete/iu);
  picker.handleInput("\u001b[24~");
  assert.deepEqual(result(), { kind: "delete", notePath: "one.md", nextSelectedPath: "two.md", query: "" });

  setKittyProtocolActive(true);
  assert.equal(resolveNoteDeleteKey(keys as never, false), "alt+ctrl+[");
});

for (const fullscreen of [false, true]) {
  test.each([
    { name: "PageDown", key: "pageDown" as const, data: "\u001b[6~" },
    { name: "Ctrl+V", key: "ctrl+v" as const, data: "\u0016" },
  ])(`native ${fullscreen ? "fullscreen" : "regular"} note paging: $name`, ({ key, data }) => {
    const previous = getKeybindings();
    setKeybindings(
      new KeybindingsManager(TUI_KEYBINDINGS, {
        "tui.altScreen.pageDown": key,
        "tui.altScreen.search": "ctrl+q",
      }),
    );
    const terminal = new FullscreenTerminal();
    terminal.rows = 16;
    const host = fullscreen ? new TuiAltScreen(terminal, false) : new TuiMainScreen(terminal, false);
    const { picker, result } = createPicker(
      Array.from({ length: 24 }, (_, index) => note(`note-${index}.md`)),
      { rows: terminal.rows, bindings: { "tui.select.pageDown": [key] } },
    );
    try {
      assert.equal(picker.capturesViewportInput, true);
      host.addChild(picker);
      host.setFocus(picker);
      host.start();
      host.renderNow(true);
      terminal.input(data);
      // The search Input remains editable, but bracketed paste must not execute paging bytes.
      terminal.input("\u001b[200~note\u0016\u001b[201~");
      assert.match(picker.render(80).join("\n"), /Search: .*note/u);
      assert.ok(picker.render(80).join("\n").includes(CURSOR_MARKER));
      if (fullscreen) {
        terminal.input("\u0011");
        host.renderNow(true);
        assert.notEqual(host.getFocusedComponent(), picker);
        terminal.input("\u001b");
        assert.equal(host.getFocusedComponent(), picker);
      }
      terminal.input("\u0003");
      assert.deepEqual(result(), { kind: "close", selectedPath: "note-7.md", query: "note" });
    } finally {
      picker.dispose();
      host.stop({ preserveScreen: true });
      setKeybindings(previous);
    }
  });
}
