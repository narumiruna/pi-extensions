import assert from "node:assert/strict";
import { KeybindingsManager, TUI_KEYBINDINGS, visibleWidth } from "@earendil-works/pi-tui";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { runQuestionnaire } from "../src/questionnaire.js";
import { createTuiHarness } from "../src/testing/index.js";

const scope = { id: "scope", header: "Scope", prompt: "How broad?", options: [{ label: "Small" }, { label: "Broad" }] };
const note = "Keep CLI compatibility";
const keep = "Keep answer and note";
const change = "Change answer and delete note";

async function withNote({
  value = note,
  multiple = false,
  confirmNoteDiscard = true,
  keybindings = new KeybindingsManager(TUI_KEYBINDINGS),
} = {}) {
  const tui = createTuiHarness({ width: 48, rows: 16, keybindings });
  const { ctx } = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  const running = runQuestionnaire(ctx, {
    questions: multiple ? [scope, { ...scope, id: "second", header: "Second" }] : [scope],
    allowNotes: true,
    confirmNoteDiscard,
    maxTextLength: 4_000,
  });
  await tui.waitForOpen();
  tui.setFocused(true);
  tui.type("n");
  tui.send(`\u001b[200~${value}\u001b[201~`);
  tui.press("tui.input.submit");
  return { tui, running };
}

test.each([
  [48, 16],
  [60, 18],
  [80, 18],
  [120, 30],
])("Keep is the safe default at %i×%i", async (width, rows) => {
  const { tui, running } = await withNote();
  tui.resize({ width, rows });
  const moved = tui.press("tui.select.down").join("\n");
  assert.match(moved, /1\. Small ✓.*→ 2\. Broad.*Change requires confirmation\./su);
  assert.doesNotMatch(moved, /Note saved\./u);
  const guard = tui.press("tui.select.confirm");
  assert.ok(guard.length <= rows);
  assert.match(guard.join("\n"), /1\. Small.*2\. Broad.*Note: Keep CLI compatibility.*→ Keep answer and note/su);
  assert.match(tui.press("tui.select.confirm").join("\n"), /→ 1\. Small ✓/u);
  assert.equal(tui.isOpen, true);
  tui.press("tui.select.confirm");
  assert.deepEqual(await running, {
    kind: "submitted",
    answers: [{ questionId: "scope", answer: "Small", wasCustom: false, optionIndex: 1, note }],
  });
});

test("only explicit changes discard a note; navigation, fragmented paste and repeat keys cannot accept", async () => {
  const { tui, running } = await withNote({ multiple: true });
  tui.press("tui.select.down");
  tui.type("n");
  for (const data of ["\t", "\u001b[D", "n", "\u001b[200~", "\u001b[B", "\r", "\u001b[201~", "\u001b[1;1:2B"]) {
    assert.ok(tui.send(data).join("\n").includes(`→ ${keep}`));
  }
  tui.press("tui.select.down");
  assert.ok(tui.send("\u001b[13;1:2u").join("\n").includes(`→ ${change}`));
  assert.match(tui.press("tui.select.cancel").join("\n"), /→ 1\. Small ✓.*Note: Keep CLI compatibility/su);
  tui.send("\u001b[27;1:2u");
  assert.equal(tui.isOpen, true);
  tui.press("tui.select.down");
  tui.type("n");
  tui.press("tui.select.down");
  const editing = tui.press("tui.select.confirm").join("\n");
  assert.match(editing, /Optional note/u);
  assert.ok(!editing.includes(note));
  assert.match(tui.send("\u001b[13;1:2u").join("\n"), /Optional note/u);
  tui.type("New note");
  tui.press("tui.input.submit");
  tui.press("tui.select.confirm");
  const review = tui.press("tui.select.confirm").join("\n");
  assert.match(review, /Scope \(Option 2\) — Broad · Note: New note/u);
  assert.ok(!review.includes(note));
  tui.press("tui.select.confirm");
  assert.deepEqual(await running, {
    kind: "submitted",
    answers: [
      { questionId: "scope", answer: "Broad", wasCustom: false, optionIndex: 2, note: "New note" },
      { questionId: "second", answer: "Small", wasCustom: false, optionIndex: 1 },
    ],
  });
});

test("a custom replacement keeps the original until valid and subsequent custom edits preserve their note", async () => {
  const { tui, running } = await withNote({ multiple: true });
  tui.press("tui.select.up");
  assert.match(tui.press("tui.select.confirm").join("\n"), /3\. Other \(free-form\).*→ Keep answer/su);
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  const invalid = tui.press("tui.input.submit").join("\n");
  assert.match(invalid, /1\. Small ✓.*Keep CLI compatibility.*Custom answer cannot be empty/su);
  tui.type("Custom");
  tui.press("tui.input.submit");
  tui.send("\u001b[D");
  assert.ok(!tui.render().join("\n").includes(note));
  tui.type("n");
  tui.type("Custom note");
  tui.press("tui.input.submit");
  assert.match(tui.press("tui.select.confirm").join("\n"), /Custom answer/u);
  tui.type(" edited");
  tui.press("tui.input.submit");
  tui.send("\u001b[D");
  tui.press("tui.select.down");
  assert.match(tui.type("n").join("\n"), /Custom edited.*1\. Small.*Custom note.*→ Keep answer/su);
  tui.press("tui.select.cancel");
  tui.press("tui.input.tab");
  tui.press("tui.select.confirm");
  tui.press("tui.select.confirm");
  assert.deepEqual(await running, {
    kind: "submitted",
    answers: [
      { questionId: "scope", answer: "Custom edited", wasCustom: true, note: "Custom note" },
      { questionId: "second", answer: "Small", wasCustom: false, optionIndex: 1 },
    ],
  });
});

test("pressing another answer on a revisited page does not move the row before release", async () => {
  const { tui, running } = await withNote({ multiple: true });
  tui.press("tui.select.confirm");
  tui.send("\u001b[D");
  const before = tui.render();
  const y = before.findIndex((line) => line.includes("2. Broad"));
  assert.ok(y >= 0);
  assert.deepEqual(tui.mouse({ type: "press", x: 3, y }), before);
  tui.mouse({ type: "release", x: 3, y });
  assert.match(tui.mouse({ type: "click", x: 3, y }).join("\n"), /Keep answer and note/u);
  tui.press("ctrl+c");
  assert.deepEqual(await running, { kind: "closed", reason: "close" });
});

test("only a fresh pointer gesture on the same decision row can discard the note", async () => {
  const { tui, running } = await withNote();
  const row = (label: string) => {
    const y = tui.render().findIndex((line) => line.includes(label));
    assert.notEqual(y, -1);
    return { x: 3, y };
  };
  const option = row("2. Broad");
  tui.mouse({ type: "press", ...option });
  tui.mouse({ type: "release", button: "none", ...option });
  tui.mouse({ type: "click", button: "none", ...option });
  const target = row(change);
  tui.mouse({ type: "click", ...target });
  tui.mouse({ type: "press", ...target });
  tui.mouse({ type: "click", ...target, clickCount: 2 });
  tui.mouse({ type: "press", ...target });
  tui.resize({ width: 60, rows: 18 });
  tui.mouse({ type: "click", ...row(change) });
  tui.mouse({ type: "press", ...row(change) });
  tui.mouse({ type: "click", ...row(keep) });
  tui.mouse({ type: "press", ...row(change) });
  tui.invalidate();
  tui.mouse({ type: "click", ...row(change) });
  tui.mouse({ type: "press", ...row(keep) });
  tui.mouse({ type: "release", ...row(keep) });
  assert.match(tui.mouse({ type: "click", ...row(keep) }).join("\n"), /→ 1\. Small ✓/u);
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  tui.mouse({ type: "press", ...row(change) });
  tui.press("tui.select.cancel");
  tui.mouse({ type: "click", ...row("1. Small") });
  assert.equal(tui.isOpen, true);
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  tui.mouse({ type: "press", ...row(change) });
  tui.mouse({ type: "release", ...row(change) });
  tui.mouse({ type: "click", ...row(change) });
  assert.deepEqual(await running, {
    kind: "submitted",
    answers: [{ questionId: "scope", answer: "Broad", wasCustom: false, optionIndex: 2 }],
  });
});

test("confirmation fits long pasted notes, strips unsafe display controls and uses effective selector keys", async () => {
  const value = `Keep\u001b]8;;https://example.invalid\u0007\u202e CLI ${"寬".repeat(2_000)}`;
  const keybindings = new KeybindingsManager(TUI_KEYBINDINGS, {
    "tui.select.down": "d",
    "tui.select.confirm": "x",
    "tui.select.cancel": "q",
  });
  const { tui, running } = await withNote({ value, keybindings });
  tui.type("d");
  const frame = tui.type("x");
  assert.match(frame.join("\n"), /Note: Keep CLI .*→ Keep answer.*x choose.*q keep/su);
  assert.doesNotMatch(frame.join("\n"), /example\.invalid|\u202e/u);
  for (const width of [48, 24, 8, 1]) {
    const resized = tui.resize({ width });
    assert.ok(resized.length <= 16);
    for (const line of resized) assert.ok(visibleWidth(line) <= width);
  }
  tui.resize({ width: 48 });
  tui.type("d");
  tui.type("q");
  tui.type("x");
  assert.deepEqual(await running, {
    kind: "submitted",
    answers: [{ questionId: "scope", answer: "Small", wasCustom: false, optionIndex: 1, note: value }],
  });
});

test.each([{ value: "   " }, { confirmNoteDiscard: false }])("no extra step for %o", async (options) => {
  const { tui, running } = await withNote(options);
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  assert.equal(tui.isOpen, false);
  assert.deepEqual(await running, {
    kind: "submitted",
    answers: [{ questionId: "scope", answer: "Broad", wasCustom: false, optionIndex: 2 }],
  });
});
