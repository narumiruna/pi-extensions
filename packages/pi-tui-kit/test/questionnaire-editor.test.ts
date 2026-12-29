import assert from "node:assert/strict";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  type KeybindingsConfig,
  KeybindingsManager,
  setKeybindings,
  TUI_KEYBINDINGS,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { runQuestionnaire } from "../src/questionnaire.js";
import { createTuiHarness } from "../src/testing/index.js";

const questions = [{ id: "scope", header: "Scope", prompt: "How broad?", options: [{ label: "Small" }] }];

function run(
  bindings: KeybindingsConfig = {},
  extra: { maxTextLength?: number; signal?: AbortSignal; isCurrent?(): boolean } = {},
) {
  const keybindings = new KeybindingsManager(TUI_KEYBINDINGS, bindings);
  const tui = createTuiHarness({ keybindings });
  const ctx = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom }).ctx as ExtensionContext;
  ctx.ui.getEditorComponent = () => assert.fail("questionnaire must not consult the host custom editor");
  ctx.ui.setEditorText = () => assert.fail("must not modify the main editor");
  ctx.ui.setEditorComponent = () => assert.fail("must not replace the main editor");
  const running = runQuestionnaire(ctx, { questions, allowNotes: true, ...extra });
  return { ctx, tui, running, keybindings };
}

function openAnswer(tui: ReturnType<typeof createTuiHarness>): void {
  tui.setFocused(true);
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
}

for (const [name, bindings] of [
  ["default", {}],
  [
    "remapped cancel, submit, and newline",
    { "tui.select.cancel": "ctrl+x", "tui.input.submit": "ctrl+s", "tui.input.newLine": "alt+enter" },
  ],
] as const) {
  test(`questionnaire uses the built-in editor and ignores the host factory (${name})`, async (t) => {
    const previous = getKeybindings();
    t.onTestFinished(() => setKeybindings(previous));
    const { tui, running, keybindings } = run(bindings);
    setKeybindings(keybindings);
    await tui.waitForOpen();
    openAnswer(tui);
    assert.match(tui.render().join("\n"), name === "default" ? /enter submit/u : /ctrl\+s submit/u);
    assert.doesNotMatch(tui.render().join("\n"), /editor keybindings/u);
    tui.type("draft");
    tui.send(name === "default" ? "\n" : "\u001b\r");
    tui.type("answer");
    tui.send(name === "default" ? "\r" : "\u0013");
    assert.deepEqual(await running, {
      kind: "submitted",
      answers: [{ questionId: "scope", answer: "draft\nanswer", wasCustom: true }],
    });
  });
}

test("questionnaire keeps selector cancellation outside built-in editing", async () => {
  const { tui, running } = run({ "tui.select.cancel": "ctrl+x" });
  await tui.waitForOpen();
  tui.send("\u0018");
  assert.deepEqual(await running, { kind: "closed", reason: "back" });
});

test("built-in editor handles optional notes without consulting the host editor", async () => {
  const { tui, running } = run();
  await tui.waitForOpen();
  tui.setFocused(true);
  tui.type("n");
  tui.type("note");
  tui.press("tui.input.submit");
  tui.press("tui.select.confirm");
  assert.deepEqual(await running, {
    kind: "submitted",
    answers: [{ questionId: "scope", answer: "Small", wasCustom: false, optionIndex: 1, note: "note" }],
  });
});

for (const raw of ["a\tb", `a${"\t".repeat(1_100)}\u202eb`]) {
  test(`native undo preserves raw paste after questionnaire validation (${raw.length} characters)`, async () => {
    const tui = createTuiHarness();
    const { ctx } = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
    (ctx as ExtensionContext).ui.getEditorComponent = () =>
      assert.fail("questionnaire must not consult the host custom editor");
    const running = runQuestionnaire(ctx, { questions, maxTextLength: raw.length });
    await tui.waitForOpen();
    openAnswer(tui);
    tui.send(`\u001b[200~${raw}\u001b[201~`);
    tui.type("x");
    tui.press("tui.input.submit");
    assert.match(tui.render().join("\n"), /characters or fewer/u);
    tui.send("\u001f");
    tui.send("\u001f");
    assert.doesNotMatch(tui.render().join("\n"), /[\p{Co}\u202e]/u);
    tui.press("tui.input.submit");
    assert.equal(tui.isOpen, false);
    assert.deepEqual(await running, {
      kind: "submitted",
      answers: [{ questionId: "scope", answer: raw, wasCustom: true }],
    });
  });
}

test("native undo in a new answer cannot restore the previous note", async () => {
  const tui = createTuiHarness();
  const { ctx } = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  (ctx as ExtensionContext).ui.getEditorComponent = () =>
    assert.fail("questionnaire must not consult the host custom editor");
  const running = runQuestionnaire(ctx, { questions, allowNotes: true });
  await tui.waitForOpen();
  tui.type("n");
  tui.send("\u001b[200~private\tnote\u001b[201~");
  tui.press("tui.input.submit");
  openAnswer(tui);
  tui.send("\u001f");
  tui.type("answer");
  tui.press("tui.input.submit");
  assert.deepEqual(await running, {
    kind: "submitted",
    answers: [{ questionId: "scope", answer: "answer", wasCustom: true }],
  });
});

test("questionnaire preserves fragmented raw paste, expanded text, and limits with the built-in editor", async () => {
  const raw = `\rraw\u001b]8;;https://example.invalid\u0007\u202e ${"\t".repeat(140_000)}\r`;
  const { tui, running } = run({}, { maxTextLength: raw.length });
  await tui.waitForOpen();
  openAnswer(tui);
  tui.send("\u001b[200~");
  tui.send(raw.slice(0, 10));
  tui.send(raw.slice(10));
  tui.send("\u001b[201~");
  for (const width of [1, 8, 40]) {
    for (const line of tui.resize({ width })) {
      assert.ok(visibleWidth(line) <= width);
      assert.equal(line.includes("\u202e"), false);
    }
  }
  tui.press("tui.input.submit");
  assert.equal(tui.isOpen, false);
  assert.deepEqual(await running, {
    kind: "submitted",
    answers: [{ questionId: "scope", answer: raw, wasCustom: true }],
  });

  const limited = run({}, { maxTextLength: 5 });
  await limited.tui.waitForOpen();
  openAnswer(limited.tui);
  limited.tui.type("too long");
  limited.tui.press("tui.input.submit");
  assert.match(limited.tui.render().join("\n"), /5 characters or fewer/u);
  assert.equal(limited.tui.isOpen, true);
  limited.tui.press("ctrl+c");
  await limited.running;
});

test("private-use literals in undo history survive later pastes", async () => {
  const tui = createTuiHarness();
  const ctx = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom }).ctx as ExtensionContext;
  ctx.ui.getEditorComponent = () => assert.fail("questionnaire must not consult the host custom editor");
  const running = runQuestionnaire(ctx, { questions });
  await tui.waitForOpen();
  openAnswer(tui);
  tui.type("a\ue000");
  tui.send("\u007f");
  tui.send("\u001b[200~\t\u001b[201~");
  tui.send("\u001f");
  tui.send("\u001f");
  tui.send(`\u001b[27;2;${0xe001}~`);
  tui.press("tui.input.submit");
  assert.deepEqual(await running, {
    kind: "submitted",
    answers: [{ questionId: "scope", answer: "a\ue000\ue001", wasCustom: true }],
  });
});

test("questionnaire treats key-like fragmented paste chunks as text", async () => {
  const tui = createTuiHarness();
  const ctx = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom }).ctx as ExtensionContext;
  ctx.ui.getEditorComponent = () => assert.fail("questionnaire must not consult the host custom editor");
  const running = runQuestionnaire(ctx, { questions });
  await tui.waitForOpen();
  openAnswer(tui);
  const chunks = ["text", "\u001b", "\u0003", "\r", "\n", "tail"];
  tui.send("\u001b[200~");
  for (const chunk of chunks) {
    tui.send(chunk);
    assert.equal(tui.isOpen, true);
  }
  tui.send("\u001b[201~");
  tui.press("tui.input.submit");
  assert.equal(tui.isOpen, false);
  assert.deepEqual(await running, {
    kind: "submitted",
    answers: [{ questionId: "scope", answer: chunks.join(""), wasCustom: true }],
  });
});

test("questionnaire ignores host editor factories across TUI, RPC, and print modes", async () => {
  const tui = createTuiHarness();
  const ctx = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom }).ctx as ExtensionContext;
  ctx.ui.getEditorComponent = () => assert.fail("TUI must not request a host editor");
  const running = runQuestionnaire(ctx, { questions });
  await tui.waitForOpen();
  openAnswer(tui);
  tui.type("built-in");
  tui.press("tui.input.submit");
  assert.equal((await running).kind, "submitted");

  const rpc = createMockContext({ mode: "rpc", hasUI: true, select: async () => "1. Small" });
  (rpc.ctx as ExtensionContext).ui.getEditorComponent = () => assert.fail("RPC must not request a TUI editor");
  assert.equal((await runQuestionnaire(rpc.ctx, { questions })).kind, "submitted");

  const print = createMockContext({ mode: "print", hasUI: false });
  (print.ctx as ExtensionContext).ui.getEditorComponent = () => assert.fail("print must not request a TUI editor");
  assert.deepEqual(await runQuestionnaire(print.ctx, { questions }), { kind: "unsupported", mode: "print" });
});
