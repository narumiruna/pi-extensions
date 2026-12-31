import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { truncateHead } from "@earendil-works/pi-coding-agent";
import * as kit from "@narumitw/pi-tui-kit";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import planMode, { normalizePlanModeQuestionParams } from "../src/plan-mode.js";
import {
  answerPlanModeQuestions,
  askPlanModeQuestions,
  MAX_PLAN_MODE_RESPONSE_LENGTH,
  PLAN_MODE_QUESTION_PARAMS,
  type PlanModeQuestion,
  planModeQuestionAnswered,
} from "../src/question-tool.js";
import { createMockContext, createMockPi } from "./support.js";

const questions: PlanModeQuestion[] = [
  {
    id: "scope",
    header: "Scope",
    question: "How broad?",
    options: [
      { label: "Small", description: "Only the bug." },
      { label: "Broad", description: "Include cleanup." },
    ],
  },
  {
    id: "tests",
    header: "Tests",
    question: "Which checks?",
    options: [
      { label: "Focused", description: "Run focused checks." },
      { label: "Full", description: "Run all checks." },
    ],
  },
];

const numberedQuestion: PlanModeQuestion = {
  id: "upgrade_scope",
  header: "升版範圍",
  question: "自動升版可以改到什麼程度？",
  options: [
    { label: "1. 同 major 升版", description: "Update compatible dependencies." },
    { label: "\u001b[31m 2. 只改 lockfile", description: "Keep existing version constraints." },
    { label: "3. 允許跨 major 👩\u200d💻", description: "Require a compatibility review." },
  ],
};
const numberedRows = [
  "1. 同 major 升版 — Update compatible dependencies.",
  "2. 只改 lockfile — Keep existing version constraints.",
  "3. 允許跨 major 👩\u200d💻 — Require a compatibility review.",
  "4. Other (free-form)",
];

const active = { isCurrent: () => true, isEnabled: () => true };

async function askForAnswers(...args: Parameters<typeof askPlanModeQuestions>) {
  const outcome = await askPlanModeQuestions(...args);
  assert.equal(outcome.kind, "submitted");
  return outcome.answers;
}

function paste(tui: ReturnType<typeof createTuiHarness>, text: string) {
  tui.send(`\u001b[200~${text}\u001b[201~`);
}

test.each([
  ["tui", false],
  ["rpc", false],
  ["print", true],
  ["json", true],
] as const)(
  "forced plan_mode_question in %s (UI: %s) returns ui_unavailable without opening a dialog",
  async (mode, hasUI) => {
    const mock = createMockPi();
    planMode(mock.pi);
    const execute = mock.tools[0]?.execute as
      | ((...args: unknown[]) => Promise<{ details?: { reason?: string } }>)
      | undefined;
    assert.ok(execute);
    const context = createMockContext({
      mode,
      hasUI,
      custom: async () => assert.fail("must not open a questionnaire"),
      select: async () => assert.fail("must not ask a question"),
    });
    await mock.commands.get("plan")?.handler("start", context.ctx);
    const result = await execute("call-1", { questions: [questions[0]] }, undefined, undefined, context.ctx);
    assert.equal(result.details?.reason, "ui_unavailable");
  },
);

test("large submissions fit Pi's tool budget without losing answer order or notes", () => {
  const answers = Array.from({ length: 250 }, (_, index) => ({
    id: `id_${index}`,
    header: "Format",
    question: "Choose a format?",
    answer: "Plain text",
    wasCustom: false,
    optionIndex: 1,
  }));
  const result = planModeQuestionAnswered([], answers);
  const text = result.content[0].text;
  assert.equal(truncateHead(text).truncated, false);
  assert.deepEqual(JSON.parse(text).answers, answers);
  assert.deepEqual(result.details.answers, answers);
  const long = answers.map((a, index) => ({ ...a, question: "Format".repeat(100), note: `note_${index}` }));
  const compact = planModeQuestionAnswered([], long);
  const reply = compact.content[0].text;
  assert.equal(truncateHead(reply).truncated, false);
  assert.deepEqual(
    JSON.parse(reply).answers,
    long.map(({ optionIndex, note }) => ({ optionIndex, note })),
  );
  assert.deepEqual(compact.details.answers, long);
  assert.equal("terminate" in compact, false);
});

test.each(["a", "漢"])(
  "oversized %s responses retain every answer and report the first omitted decision",
  async (unit) => {
    const base = questions[0];
    assert.ok(base);
    const batch = Array.from({ length: 13 }, (_, i) => ({ ...base, id: `id_${i}` }));
    const answer = unit.repeat(MAX_PLAN_MODE_RESPONSE_LENGTH);
    const f = createMockContext({
      mode: "rpc",
      hasUI: true,
      select: async () => "3. Other (free-form)",
      editor: async () => answer,
    });
    const result = await answerPlanModeQuestions(batch, f.ctx, active);
    const text = result.content[0].text;
    assert.equal(truncateHead(text).truncated, false);
    const payload = JSON.parse(text);
    const shown = payload.answers.length;
    assert.ok(shown > 0 && shown < batch.length);
    assert.equal(payload.truncated, true);
    assert.equal(payload.totalAnswers, batch.length);
    assert.deepEqual(payload.answers, Array(shown).fill({ answer }));
    assert.match(payload.message, /tool result details.*do not (?:guess|finalize)/iu);
    assert.ok("terminate" in result && result.terminate);
    assert.ok("answers" in result.details);
    assert.deepEqual(
      result.details.answers?.map((a) => [a.id, a.answer]),
      batch.map((q) => [q.id, answer]),
    );
    const missing = shown === 12 ? "question 13" : `questions ${shown + 1}–13`;
    assert.ok(f.notifications.some(({ message }) => message.includes(missing)));
  },
);

test("an interrupted or wrong-session question cannot authorize plain-text fallback", async () => {
  const mock = createMockPi();
  planMode(mock.pi);
  const { ctx } = createMockContext({ mode: "print", hasUI: true });
  await mock.commands.get("plan")?.handler("start", ctx);
  const execute = mock.tools.find((t) => t.name === "plan_mode_question")?.execute as (
    ...args: unknown[]
  ) => Promise<{ details: { reason?: string } }>;
  const other = createMockContext({ mode: "print", hasUI: true });
  for (const [context, signal] of [
    [ctx, AbortSignal.abort()],
    [other.ctx, undefined],
  ] as const) {
    const result = await execute("old", { questions }, signal, undefined, context);
    assert.equal(result.details.reason, "stale");
  }
});

test("normalizePlanModeQuestionParams accepts original numbered labels", () => {
  assert.deepEqual(normalizePlanModeQuestionParams({ questions: [numberedQuestion] }), {
    ok: true,
    questions: [numberedQuestion],
  });
  assert.deepEqual(normalizePlanModeQuestionParams({ questions: [] }), {
    ok: false,
    error: "questions must contain at least one item",
  });
});

test("question count is uncapped, but every question still needs two to four options", () => {
  const schema = PLAN_MODE_QUESTION_PARAMS.properties.questions;
  assert.equal("maxItems" in schema, false);
  assert.doesNotMatch(schema.description, /prefer 1|exceed 3/iu);
  assert.match(schema.description, /independent questions/u);
  assert.equal(normalizePlanModeQuestionParams({ questions: Array(100).fill(numberedQuestion) }).ok, true);
  for (const size of [1, 5]) {
    const invalid = { ...numberedQuestion, options: Array(size).fill(numberedQuestion.options[0]) };
    const result = normalizePlanModeQuestionParams({ questions: [...Array(4).fill(numberedQuestion), invalid] });
    assert.deepEqual(result, { ok: false, error: "question 5 options must contain 2-4 items" });
  }
});

test.each(["tui", "rpc"] as const)("%s submits a single questionnaire beyond the old cap in order", async (mode) => {
  const base = questions[0];
  assert.ok(base);
  const batch = Array.from({ length: 12 }, (_, index) => ({
    ...base,
    id: `q_${index}`,
    header: `Q${index}`,
    question: `Scope for module ${index}?`,
  }));
  const mock = createMockPi();
  planMode(mock.pi);
  const tui = createTuiHarness({ width: 60, rows: 30 });
  let selected = 0;
  const { ctx } = createMockContext({
    mode,
    hasUI: true,
    custom: tui.custom,
    select: async (_title: string, options: string[]) => options[selected++ % 2],
  });
  try {
    await mock.commands.get("plan")?.handler("start", ctx);
    const execute = mock.tools.find((tool) => tool.name === "plan_mode_question")?.execute as (
      ...args: unknown[]
    ) => Promise<{ details: { answers: { id: string; answer: string }[] } }>;
    const result = execute("batch", { questions: batch }, undefined, undefined, ctx);
    if (mode === "tui") {
      await tui.waitForOpen();
      tui.setFocused(true);
      for (const index of batch.keys()) {
        if (index % 2) tui.press("tui.select.down");
        tui.press("tui.select.confirm");
      }
      tui.press("tui.select.confirm");
    }
    assert.deepEqual(
      (await result).details.answers.map(({ id, answer }) => [id, answer]),
      batch.map(({ id }, index) => [id, index % 2 ? "Broad" : "Small"]),
    );
    assert.equal(tui.openCount, mode === "tui" ? 1 : 0);
    assert.equal(selected, mode === "rpc" ? batch.length : 0);
  } finally {
    tui.dispose();
    await mock.events.get("session_shutdown")?.[0]?.({ reason: "quit" }, ctx);
  }
});

test("the Kit runner preserves domain fields, notes, raw answers, and duplicate domain ids", async () => {
  const duplicateIds = questions.map((question) => ({ ...question, id: "decision" }));
  const tui = createTuiHarness({ width: 60, rows: 30 });
  const capturedOptions: Parameters<typeof tui.custom>[1][] = [];
  const custom: typeof tui.custom = (factory, options) => {
    capturedOptions.push(options);
    return tui.custom(factory, options);
  };
  const context = createMockContext({ mode: "tui", hasUI: true, custom });
  const running = askForAnswers(duplicateIds, context.ctx);
  await tui.waitForOpen();
  tui.setFocused(true);

  tui.press("tui.select.down");
  tui.type("n");
  paste(tui, "keep this note");
  tui.press("tui.input.submit");
  tui.press("tui.select.confirm");
  tui.press("tui.select.down");
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  paste(tui, "  custom answer  ");
  tui.press("tui.input.submit");
  tui.press("tui.select.confirm");

  assert.deepEqual(await running, [
    {
      id: "decision",
      header: "Scope",
      question: "How broad?",
      answer: "Broad",
      wasCustom: false,
      optionIndex: 2,
      note: "keep this note",
    },
    {
      id: "decision",
      header: "Tests",
      question: "Which checks?",
      answer: "  custom answer  ",
      wasCustom: true,
    },
  ]);
  assert.deepEqual(capturedOptions, [{ blocked: { kind: "question", message: "Answer Plan mode questions" } }]);
});

test("single-question changes submit only the confirmed replacement to the model", async () => {
  const tui = createTuiHarness({ width: 48, rows: 16 });
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  const running = answerPlanModeQuestions([questions[0]], context.ctx, active);
  await tui.waitForOpen();
  tui.type("n");
  paste(tui, "Keep CLI compatibility");
  tui.press("tui.input.submit");
  tui.press("tui.select.down");
  const confirmation = tui.press("tui.select.confirm");
  assert.equal(tui.isOpen, true);
  assert.match(confirmation.join("\n"), /1\. Small.*2\. Broad.*Note: Keep CLI compatibility.*→ Keep answer/su);
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  const result = await running;
  const answers = [
    { id: "scope", header: "Scope", question: "How broad?", answer: "Broad", wasCustom: false, optionIndex: 2 },
  ];
  assert.deepEqual(JSON.parse(result.content[0].text), { cancelled: false, answers });
  assert.deepEqual(result.details, { cancelled: false, questions: [questions[0]], answers });
});

test.each(["cancelled", "stale", "discussion_requested"])(
  "closing a pending note change returns %s without leaking unfinished answers",
  async (reason) => {
    const controller = new AbortController();
    const tui = createTuiHarness({ width: 60, rows: 18 });
    const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
    const running = answerPlanModeQuestions(questions, context.ctx, {
      ...active,
      signal: controller.signal,
      discussionRequested: () => controller.signal.aborted && reason === "discussion_requested",
    });
    await tui.waitForOpen();
    tui.type("n");
    paste(tui, "Keep CLI compatibility");
    tui.press("tui.input.submit");
    tui.press("tui.select.down");
    assert.match(tui.type("n").join("\n"), /→ Keep answer and note/u);
    if (reason === "cancelled") tui.press("ctrl+c");
    else controller.abort();
    const result = await running;
    assert.equal(tui.isOpen, false);
    assert.deepEqual(result.details, { cancelled: true, reason, questions });
    assert.doesNotMatch(result.content[0].text, /Keep CLI compatibility/u);
    assert.equal("terminate" in result && result.terminate, reason === "discussion_requested");
  },
);

test("the Kit RPC runner preserves limits, ordering, and answer metadata", async () => {
  const selections = ["1. Small — Only the bug.", "3. Other (free-form)"];
  const editorAnswers = ["x".repeat(MAX_PLAN_MODE_RESPONSE_LENGTH + 1), "rpc custom"];
  const context = createMockContext({
    mode: "rpc",
    hasUI: true,
    select: async () => selections.shift(),
    editor: async () => editorAnswers.shift(),
    confirm: async () => assert.fail("RPC must not confirm note changes"),
    custom: async () => assert.fail("RPC must not open custom TUI"),
  });
  const result = await answerPlanModeQuestions(questions, context.ctx, active);
  const answers = [
    {
      id: "scope",
      header: "Scope",
      question: "How broad?",
      answer: "Small",
      wasCustom: false,
      optionIndex: 1,
    },
    {
      id: "tests",
      header: "Tests",
      question: "Which checks?",
      answer: "rpc custom",
      wasCustom: true,
    },
  ];
  assert.deepEqual(JSON.parse(result.content[0].text), { cancelled: false, answers });
  assert.deepEqual(result.details, { cancelled: false, questions, answers });
  assert.ok(!("isError" in result));
  assert.ok(context.notifications.some(({ message }) => message.includes("4,000")));
});

test("TUI shows one number per choice and returns the original numbered label", async () => {
  const tui = createTuiHarness({ width: 80, rows: 30 });
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  const running = askForAnswers([numberedQuestion], context.ctx);
  await tui.waitForOpen();
  tui.setFocused(true);
  const rows = tui.render().map((line) => stripVTControlCharacters(line).replace(/^\s*(?:→\s*)?/u, ""));
  tui.press("tui.select.down");
  tui.type("n");
  paste(tui, "keep this note");
  tui.press("tui.input.submit");
  tui.press("tui.select.confirm");

  assert.deepEqual(await running, [
    {
      id: numberedQuestion.id,
      header: numberedQuestion.header,
      question: numberedQuestion.question,
      answer: "\u001b[31m 2. 只改 lockfile",
      wasCustom: false,
      optionIndex: 2,
      note: "keep this note",
    },
  ]);
  assert.deepEqual(
    rows.filter((row) => /^[1-4]\. /u.test(row)),
    numberedRows,
  );
});

test.each([".", ")"])("RPC shows one number for the %s marker and keeps the original label", async (marker) => {
  const question = {
    ...numberedQuestion,
    options: numberedQuestion.options.map((option, index) => ({
      ...option,
      label: option.label.replace(`${index + 1}.`, `${index + 1}${marker}`),
    })),
  };
  let offeredChoices: string[] = [];
  const context = createMockContext({
    mode: "rpc",
    hasUI: true,
    select: async (_title: string, choices: string[]) => {
      offeredChoices = choices;
      return choices[1];
    },
  });
  assert.deepEqual(await askForAnswers([question], context.ctx), [
    {
      id: question.id,
      header: question.header,
      question: question.question,
      answer: `\u001b[31m 2${marker} 只改 lockfile`,
      wasCustom: false,
      optionIndex: 2,
    },
  ]);
  assert.deepEqual(offeredChoices, numberedRows);
});

test.each([1, 2])("TUI review identifies option %i when labels match after prefix removal", async (optionIndex) => {
  const scope: PlanModeQuestion = {
    ...questions[0],
    options: [
      { label: "1) Use defaults", description: "Use workspace defaults." },
      { label: "2) Use defaults", description: "Use user defaults." },
    ],
  };
  const tui = createTuiHarness({ width: 80, rows: 30 });
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  const running = askForAnswers([scope, questions[1]], context.ctx);
  await tui.waitForOpen();
  tui.setFocused(true);
  const choices = stripVTControlCharacters(tui.render().join("\n"));
  if (optionIndex === 2) tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  tui.press("tui.select.confirm");
  const summary = stripVTControlCharacters(tui.render().join("\n"));
  tui.press("tui.select.confirm");

  const answers = await running;
  assert.match(choices, /1\. Use defaults — Use workspace defaults\./u);
  assert.match(choices, /2\. Use defaults — Use user defaults\./u);
  assert.ok(summary.includes(`1. Scope (Option ${optionIndex}) — Use defaults`));
  assert.match(summary, /2\. Tests \(Option 1\) — Focused/u);
  assert.partialDeepStrictEqual(answers[0], { answer: `${optionIndex}) Use defaults`, optionIndex });
});

test("TUI keeps the full sequence when a label has no visible text after its marker", async () => {
  const label = "2) \u200b \u200d";
  const question: PlanModeQuestion = {
    ...questions[0],
    options: [{ label: "1) Small" }, { label }],
  };
  const tui = createTuiHarness({ width: 80, rows: 30 });
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  const running = askForAnswers([question], context.ctx);
  await tui.waitForOpen();
  tui.setFocused(true);
  const choices = stripVTControlCharacters(tui.render().join("\n"));
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");

  const answers = await running;
  assert.match(choices, /1\. 1\) Small/u);
  assert.match(choices, /2\. 2\) /u);
  assert.partialDeepStrictEqual(answers[0], { answer: label, optionIndex: 2 });
});

test.each([
  { name: "mixed labels", labels: ["\u001b[31m 1. Same major", "Lockfile only"] },
  { name: "mismatched positions", labels: ["1. Same major", "3. Across major"] },
  { name: "mixed markers", labels: ["1) Same major", "2. Across major"] },
  { name: "a missing label after a prefix", labels: ["1) Same major", "2) \u001b[31m"] },
  { name: "whitespace after a prefix", labels: ["1) Same major", "2)   "] },
  { name: "zero-width space after a prefix", labels: ["1) Same major", "2) \u200b"] },
  { name: "variation selector after a prefix", labels: ["1) Same major", "2) \ufe0f"] },
  { name: "mixed invisible remainder", labels: ["1) Same major", "2) \u200b \u2060\u00ad\u034f\ufe0f "] },
  { name: "non-printing marks and spaces after a prefix", labels: ["1. Same major", "2. \u0301 \u{e0100}"] },
  { name: "numeric content", labels: ["1.5 GiB", "2 MB", "2026. Plan"] },
])("RPC preserves $name instead of removing a partial sequence", async ({ labels }) => {
  let offeredChoices: string[] = [];
  const context = createMockContext({
    mode: "rpc",
    hasUI: true,
    select: async (_title: string, choices: string[]) => {
      offeredChoices = choices;
      return undefined;
    },
  });
  await askPlanModeQuestions([{ ...numberedQuestion, options: labels.map((label) => ({ label })) }], context.ctx);
  assert.deepEqual(offeredChoices, [
    ...labels.map((label, index) => `${index + 1}. ${stripVTControlCharacters(label)}`),
    `${labels.length + 1}. Other (free-form)`,
  ]);
});

test("RPC keeps visible remainders unchanged when removing option prefixes", async () => {
  const remainders = ["\u200b Visible\ufe0f", "保留\u2060文字"];
  let offeredChoices: string[] = [];
  const context = createMockContext({
    mode: "rpc",
    hasUI: true,
    select: async (_title: string, choices: string[]) => {
      offeredChoices = choices;
      return choices[0];
    },
  });
  const labels = remainders.map((remainder, index) => `${index + 1}) ${remainder}`);
  const answers = await askForAnswers(
    [{ ...numberedQuestion, options: labels.map((label) => ({ label })) }],
    context.ctx,
  );
  assert.deepEqual(offeredChoices, [
    ...remainders.map((remainder, index) => `${index + 1}. ${remainder}`),
    "3. Other (free-form)",
  ]);
  assert.equal(answers[0]?.answer, labels[0]);
});

test("the adapter sanitizes mixed display text without mutating raw domain answers", async () => {
  const control = "\u001b[31m";
  const rawHeader = `Visible${control}`;
  const rawLabel = `Unsafe${control}`;
  const unsafeQuestions: PlanModeQuestion[] = [
    {
      id: "unsafe",
      header: rawHeader,
      question: control,
      options: [
        { label: rawLabel, description: "First choice." },
        { label: "Safe", description: "Second choice." },
      ],
    },
  ];
  let offeredTitle = "";
  let offeredChoices: string[] = [];
  const context = createMockContext({
    mode: "rpc",
    hasUI: true,
    select: async (title: string, choices: string[]) => {
      offeredTitle = title;
      offeredChoices = choices;
      return choices[0];
    },
  });
  const answers = await askForAnswers(unsafeQuestions, context.ctx);
  assert.equal(offeredTitle, "Visible: Question 1");
  assert.equal(offeredChoices[0], "1. Unsafe — First choice.");
  assert.equal(answers[0]?.answer, rawLabel);
  assert.equal(answers[0]?.header, rawHeader);
  assert.equal(answers[0]?.question, control);
});

function assertToolError(
  result: Awaited<ReturnType<typeof answerPlanModeQuestions>>,
  reason: "questionnaire_failed" | "invalid_response",
) {
  const message =
    reason === "questionnaire_failed"
      ? "The Plan-mode questionnaire failed. No user decision was recorded."
      : "The Plan-mode questionnaire returned an empty or invalid answer.";
  assert.deepEqual(JSON.parse(result.content[0].text), { reason, message });
  assert.deepEqual(result.details, { reason, questions });
  assert.ok("isError" in result && result.isError);
  assert.ok(!("terminate" in result));
}

test("RPC select failure is a tool error, not a closed questionnaire", async () => {
  const failed = createMockContext({
    mode: "rpc",
    hasUI: true,
    select: async () => {
      throw new Error("private RPC failure");
    },
  });
  const closed = createMockContext({ mode: "rpc", hasUI: true, select: async () => undefined });
  const failedResult = await answerPlanModeQuestions(questions, failed.ctx, active);
  const closedResult = await answerPlanModeQuestions(questions, closed.ctx, active);

  assert.deepEqual(failed.notifications, [{ level: "error", message: "Questionnaire failed: private RPC failure" }]);
  assert.deepEqual(closed.notifications, []);
  assertToolError(failedResult, "questionnaire_failed");
  assert.deepEqual(JSON.parse(closedResult.content[0].text), {
    cancelled: true,
    reason: "cancelled",
    message: "The Plan-mode questionnaire closed without answers.",
  });
  assert.deepEqual(closedResult.details, { cancelled: true, reason: "cancelled", questions });
  assert.ok(!("isError" in closedResult));
});

test("unsupported, stale, and failed interactions retain distinct reasons", async () => {
  const unsupported = createMockContext({ mode: "print", hasUI: false });
  const stale = createMockContext({ mode: "tui", custom: async () => undefined });
  for (const [context, reason] of [
    [unsupported, "ui_unavailable"],
    [stale, "stale"],
  ] as const) {
    const result = await answerPlanModeQuestions(questions, context.ctx, active);
    assert.deepEqual(result.details, { cancelled: true, reason, questions });
    assert.equal(JSON.parse(result.content[0].text).reason, reason);
    assert.ok(!("isError" in result));
  }
  const invalid = createMockContext({ mode: "rpc", hasUI: true });
  assert.equal((await askPlanModeQuestions([], invalid.ctx)).kind, "error");
  assert.match(invalid.notifications[0]?.message ?? "", /at least one question/u);
});

test("a blank RPC custom answer invalidates the whole submission", async () => {
  const selections = ["1. Small — Only the bug.", "3. Other (free-form)"];
  const blank = createMockContext({
    mode: "rpc",
    hasUI: true,
    select: async () => selections.shift(),
    editor: async () => "   ",
  });
  assertToolError(await answerPlanModeQuestions(questions, blank.ctx, active), "invalid_response");
});

const first = { questionId: "0", answer: "Small", wasCustom: false, optionIndex: 1 };
const second = { questionId: "1", answer: "Private answer", wasCustom: true };

test("submitted answers follow question order, not the runner's return order", async () => {
  vi.spyOn(kit, "runQuestionnaire").mockResolvedValueOnce({ kind: "submitted", answers: [second, first] });
  const context = createMockContext({ mode: "rpc" });
  const answers = await askForAnswers(questions, context.ctx);
  assert.deepEqual(
    answers.map(({ id, answer }) => [id, answer]),
    [
      ["scope", "Small"],
      ["tests", "Private answer"],
    ],
  );
});

test.each([
  { name: "missing answer", answers: [first] },
  { name: "duplicate index", answers: [first, first] },
  { name: "unknown index", answers: [first, { ...second, questionId: "2" }] },
  { name: "noncanonical index", answers: [first, { ...second, questionId: "01" }] },
  { name: "invalid option", answers: [{ ...first, optionIndex: 3 }, second] },
  { name: "custom answer with option", answers: [first, { ...second, optionIndex: 1 }] },
])("rejects a submission with $name without leaking partial answers", async ({ answers }) => {
  vi.spyOn(kit, "runQuestionnaire").mockResolvedValueOnce({ kind: "submitted", answers });
  const context = createMockContext({ mode: "rpc" });
  assertToolError(await answerPlanModeQuestions(questions, context.ctx, active), "invalid_response");
});

test("a failed Kit import returns a safe tool error before any UI opens", async () => {
  vi.doMock("@narumitw/pi-tui-kit", () => {
    throw new Error("private import failure");
  });
  try {
    const context = createMockContext({ mode: "rpc" });
    assertToolError(await answerPlanModeQuestions(questions, context.ctx, active), "questionnaire_failed");
    assert.deepEqual(context.notifications, []);
  } finally {
    vi.doUnmock("@narumitw/pi-tui-kit");
  }
});

test("an unexpected questionnaire rejection returns a safe tool error", async () => {
  vi.spyOn(kit, "runQuestionnaire").mockRejectedValueOnce(new Error("private runner error"));
  const context = createMockContext({ mode: "rpc" });
  assertToolError(await answerPlanModeQuestions(questions, context.ctx, active), "questionnaire_failed");
});

test.each([
  { current: false, enabled: false, discussion: true, reason: "stale" },
  { current: true, enabled: false, discussion: true, reason: "plan_mode_inactive" },
  { current: true, enabled: true, discussion: true, reason: "discussion_requested" },
  { current: true, enabled: true, discussion: false, reason: "stale" },
])(
  "a late rejection after abort respects $reason (current=$current)",
  async ({ current, enabled, discussion, reason }) => {
    const controller = new AbortController();
    const context = createMockContext({ mode: "rpc" });
    vi.spyOn(kit, "runQuestionnaire").mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("late rejection");
    });
    const result = await answerPlanModeQuestions(questions, context.ctx, {
      isCurrent: () => !controller.signal.aborted || current,
      isEnabled: () => !controller.signal.aborted || enabled,
      discussionRequested: () => controller.signal.aborted && discussion,
      signal: controller.signal,
    });
    assert.deepEqual(result.details, { cancelled: true, reason, questions });
    assert.equal(JSON.parse(result.content[0].text).reason, reason);
    assert.ok(!("isError" in result));
    assert.equal("terminate" in result && result.terminate, reason === "discussion_requested");
  },
);

test("answerPlanModeQuestions revalidates session and Plan mode after the runner", async () => {
  let current = true;
  const replaced = createMockContext({
    mode: "rpc",
    hasUI: true,
    select: async () => {
      current = false;
      return "1. Small — Only the bug.";
    },
  });
  const staleResult = await answerPlanModeQuestions([questions[0]], replaced.ctx, {
    isCurrent: () => current,
    isEnabled: () => true,
  });
  assert.ok("reason" in staleResult.details);
  assert.equal(staleResult.details.reason, "stale");
  assert.match(staleResult.content[0]?.text ?? "", /session changed/u);

  let enabled = true;
  const deactivated = createMockContext({
    mode: "rpc",
    hasUI: true,
    select: async () => {
      enabled = false;
      return "1. Small — Only the bug.";
    },
  });
  const inactiveResult = await answerPlanModeQuestions([questions[0]], deactivated.ctx, {
    isCurrent: () => true,
    isEnabled: () => enabled,
  });
  assert.ok("reason" in inactiveResult.details);
  assert.equal(inactiveResult.details.reason, "plan_mode_inactive");
  assert.match(inactiveResult.content[0]?.text ?? "", /no longer active/u);
});

test("owner abort closes the Kit interaction without publishing answers", async () => {
  const controller = new AbortController();
  const tui = createTuiHarness({ width: 60, rows: 30 });
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    custom: tui.custom,
    signal: controller.signal,
  });
  const running = answerPlanModeQuestions(questions, context.ctx, active);
  await tui.waitForOpen();
  controller.abort(new DOMException("Session replaced", "AbortError"));
  assert.deepEqual((await running).details, { cancelled: true, reason: "stale", questions });
  assert.equal(tui.isOpen, false);
});
