import { DEFAULT_MAX_BYTES, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { QuestionnaireAnswer, QuestionnaireQuestion, RunQuestionnaireResult } from "@narumitw/pi-tui-kit";

export const PLAN_MODE_QUESTION_TOOL_NAME = "plan_mode_question";
export const MAX_PLAN_MODE_RESPONSE_LENGTH = 4_000;

export type PlanModeQuestionOption = {
  label: string;
  description?: string;
};

export type PlanModeQuestion = {
  id: string;
  header: string;
  question: string;
  options: PlanModeQuestionOption[];
};

export type PlanModeQuestionAnswer = {
  id: string;
  header: string;
  question: string;
  answer: string;
  wasCustom: boolean;
  optionIndex?: number;
  note?: string;
};

type PlanModeQuestionReason =
  | "cancelled"
  | "stale"
  | "ui_unavailable"
  | "plan_mode_inactive"
  | "invalid_input"
  | "discussion_requested"
  | "questions_paused";

type QuestionFailure = "questionnaire_failed" | "invalid_response";

type QuestionOutcome =
  | Exclude<RunQuestionnaireResult<string>, { kind: "submitted" }>
  | { kind: "submitted"; answers: PlanModeQuestionAnswer[] }
  | { kind: "invalid_response" };

type PlanModeQuestionDetails = {
  cancelled: boolean;
  reason?: PlanModeQuestionReason;
  questions: PlanModeQuestion[];
  answers?: PlanModeQuestionAnswer[];
};

export const PLAN_MODE_QUESTION_PARAMS = {
  type: "object",
  additionalProperties: false,
  required: ["questions"],
  properties: {
    questions: {
      type: "array",
      minItems: 1,
      description: "Group independent questions in one call. Ask prerequisites before dependent questions.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "header", "question", "options"],
        properties: {
          id: {
            type: "string",
            description: "Stable identifier for mapping answers (snake_case).",
          },
          header: {
            type: "string",
            description: "Short header label shown in the UI (12 or fewer chars).",
          },
          question: { type: "string", description: "Single-sentence prompt shown to the user." },
          options: {
            type: "array",
            minItems: 2,
            maxItems: 4,
            description:
              "Provide 2-4 mutually exclusive choices. Put the recommended option first when there is a clear default.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["label", "description"],
              properties: {
                label: {
                  type: "string",
                  description:
                    "Plain-text label (1-5 words) with no list numbers or bullets. The questionnaire adds the numbers.",
                },
                description: {
                  type: "string",
                  description: "One short sentence explaining impact/tradeoff if selected.",
                },
              },
            },
          },
        },
      },
    },
  },
} as const;

type NormalizePlanModeQuestionParamsResult = { ok: true; questions: PlanModeQuestion[] } | { ok: false; error: string };

export function normalizePlanModeQuestionParams(input: unknown): NormalizePlanModeQuestionParamsResult {
  if (!isRecord(input) || !Array.isArray(input.questions)) {
    return { ok: false, error: "questions must be an array" };
  }
  if (input.questions.length === 0) {
    return { ok: false, error: "questions must contain at least one item" };
  }

  const questions: PlanModeQuestion[] = [];
  for (const [questionIndex, rawQuestion] of input.questions.entries()) {
    if (!isRecord(rawQuestion)) {
      return { ok: false, error: `question ${questionIndex + 1} must be an object` };
    }
    const id = stringField(rawQuestion.id);
    const header = stringField(rawQuestion.header);
    const question = stringField(rawQuestion.question);
    if (!id || !header || !question) {
      return {
        ok: false,
        error: `question ${questionIndex + 1} requires non-empty id, header, and question`,
      };
    }
    if (!Array.isArray(rawQuestion.options)) {
      return { ok: false, error: `question ${questionIndex + 1} options must be an array` };
    }
    if (rawQuestion.options.length < 2 || rawQuestion.options.length > 4) {
      return { ok: false, error: `question ${questionIndex + 1} options must contain 2-4 items` };
    }
    const options: PlanModeQuestionOption[] = [];
    for (const [optionIndex, rawOption] of rawQuestion.options.entries()) {
      if (!isRecord(rawOption)) {
        return {
          ok: false,
          error: `question ${questionIndex + 1} option ${optionIndex + 1} must be an object`,
        };
      }
      const label = stringField(rawOption.label);
      if (!label) {
        return {
          ok: false,
          error: `question ${questionIndex + 1} option ${optionIndex + 1} requires a label`,
        };
      }
      const description = stringField(rawOption.description);
      if (!description) {
        return {
          ok: false,
          error: `question ${questionIndex + 1} option ${optionIndex + 1} requires a description`,
        };
      }
      options.push({ label, description });
    }
    questions.push({ id, header, question, options });
  }
  return { ok: true, questions };
}

export async function answerPlanModeQuestions(
  questions: PlanModeQuestion[],
  ctx: ExtensionContext,
  lifecycle: {
    isCurrent(): boolean;
    isEnabled(): boolean;
    signal?: AbortSignal;
    discussionRequested?(): boolean;
  },
) {
  const signal = lifecycle.signal ?? ctx.signal;
  const outcome = await askPlanModeQuestions(
    questions,
    ctx,
    () => lifecycle.isCurrent() && lifecycle.isEnabled(),
    signal,
  ).catch(() => ({ kind: "error" as const }));
  if (!lifecycle.isCurrent()) {
    return planModeQuestionCancelled(
      questions,
      "stale",
      "Plan-mode question expired because the workflow or session changed.",
    );
  }
  if (!lifecycle.isEnabled()) {
    return planModeQuestionCancelled(
      questions,
      "plan_mode_inactive",
      "Plan-mode question cancelled because Plan mode is no longer active.",
    );
  }
  if (lifecycle.discussionRequested?.()) {
    return {
      ...planModeQuestionCancelled(
        questions,
        "discussion_requested",
        "The user switched to free discussion without submitting answers. Wait for the user to speak; do not reopen the questionnaire.",
      ),
      terminate: true,
    };
  }
  if (signal?.aborted) return planModeQuestionCancelled(questions, "stale", "Plan-mode question interrupted.");

  switch (outcome.kind) {
    case "submitted": {
      const result = planModeQuestionAnswered(questions, outcome.answers);
      const shown = result.details.shownAnswers;
      if (shown !== undefined) {
        try {
          ctx.ui.notify(answerOverflowMessage(shown, questions.length), "warning");
        } catch {
          return result;
        }
      }
      return result;
    }
    case "closed":
      return planModeQuestionCancelled(questions, "cancelled", "The Plan-mode questionnaire closed without answers.");
    case "stale":
      return planModeQuestionCancelled(questions, "stale", "Plan-mode question expired.");
    case "unsupported":
      return planModeQuestionCancelled(questions, "ui_unavailable", "Interactive UI is unavailable.");
    case "invalid_response":
      return planModeQuestionFailed(questions, "invalid_response");
    case "error":
      return planModeQuestionFailed(questions, "questionnaire_failed");
    default:
      outcome satisfies never;
      return planModeQuestionFailed(questions, "questionnaire_failed");
  }
}

export async function askPlanModeQuestions(
  questions: PlanModeQuestion[],
  ctx: ExtensionContext,
  shouldContinue: () => boolean = () => true,
  signal: AbortSignal | undefined = ctx.signal,
): Promise<QuestionOutcome> {
  const { runQuestionnaire, sanitizeTerminalText } = await import("@narumitw/pi-tui-kit");
  if (!shouldContinue()) return { kind: "stale" };
  const runnerQuestions: QuestionnaireQuestion<string>[] = questions.map((question, index) => ({
    id: String(index),
    header: displayText(question.header, `Question ${index + 1}`, sanitizeTerminalText),
    prompt: displayText(question.question, `Question ${index + 1}`, sanitizeTerminalText),
    options: displayOptions(question.options, sanitizeTerminalText),
  }));
  const result = await runQuestionnaire(ctx, {
    blocked: { kind: "question", message: "Answer Plan mode questions" },
    questions: runnerQuestions,
    allowNotes: true,
    confirmNoteDiscard: true,
    maxTextLength: MAX_PLAN_MODE_RESPONSE_LENGTH,
    signal,
    isCurrent: shouldContinue,
  });
  if (!shouldContinue()) return { kind: "stale" };
  if (result.kind !== "submitted") return result;
  const answers = mapSubmittedAnswers(questions, result.answers);
  return answers ? { kind: "submitted", answers } : { kind: "invalid_response" };
}

function mapSubmittedAnswers(
  questions: PlanModeQuestion[],
  submitted: QuestionnaireAnswer<string>[],
): PlanModeQuestionAnswer[] | undefined {
  if (!Array.isArray(submitted) || submitted.length !== questions.length) return undefined;

  const answers: PlanModeQuestionAnswer[] = [];
  for (const answer of submitted) {
    if (
      typeof answer?.questionId !== "string" ||
      typeof answer.wasCustom !== "boolean" ||
      typeof answer.answer !== "string" ||
      (answer.note !== undefined && typeof answer.note !== "string")
    ) {
      return undefined;
    }
    const index = Number(answer.questionId);
    const question = questions[index];
    if (!Number.isSafeInteger(index) || String(index) !== answer.questionId || !question || answers[index]) {
      return undefined;
    }
    if (answer.wasCustom) {
      if (answer.optionIndex !== undefined || !answer.answer.trim()) return undefined;
      answers[index] = answerFor(question, answer.answer, answer);
    } else {
      if (answer.optionIndex === undefined || !Number.isSafeInteger(answer.optionIndex)) return undefined;
      const option = question.options[answer.optionIndex - 1];
      if (!option) return undefined;
      answers[index] = answerFor(question, option.label, answer);
    }
  }
  return answers;
}

function displayOptions(
  options: PlanModeQuestionOption[],
  sanitize: (value: string) => string,
): PlanModeQuestionOption[] {
  const sanitized = options.map((option, index) => ({
    ...option,
    label: displayText(option.label, `Option ${index + 1}`, sanitize),
  }));
  if (sanitized.length < 2) return sanitized;

  const unnumbered: PlanModeQuestionOption[] = [];
  let marker: string | undefined;
  for (const [index, option] of sanitized.entries()) {
    const match = option.label.trimStart().match(/^(\d+)([.)])\s+(\S.*)$/u);
    const label = match?.[3];
    if (!label || match[1] !== String(index + 1) || (marker !== undefined && match[2] !== marker)) {
      return sanitized;
    }
    if (!/[^\s\p{Default_Ignorable_Code_Point}]/u.test(label)) return sanitized;
    if (visibleWidth(label.replace(/\s/gu, "")) === 0) return sanitized;
    marker = match[2];
    unnumbered.push({ ...option, label });
  }
  return unnumbered;
}

function displayText(value: string, fallback: string, sanitize: (value: string) => string): string {
  const sanitized = sanitize(value);
  return sanitized.trim() ? sanitized : fallback;
}

function answerFor(
  question: PlanModeQuestion,
  answer: string,
  options: { wasCustom: boolean; optionIndex?: number; note?: string },
): PlanModeQuestionAnswer {
  const result: PlanModeQuestionAnswer = {
    id: question.id,
    header: question.header,
    question: question.question,
    answer,
    wasCustom: options.wasCustom,
  };
  if (options.optionIndex !== undefined) result.optionIndex = options.optionIndex;
  if (options.note !== undefined) result.note = options.note;
  return result;
}

export function answerOverflowMessage(shown: number, total: number) {
  const missing = shown + 1 === total ? `question ${total}` : `questions ${shown + 1}–${total}`;
  return `The model did not receive answers to ${missing}. Review the full tool result and send a short summary of those answers to continue.`;
}

function answerOutput(answers: PlanModeQuestionAnswer[]) {
  const text = JSON.stringify({ cancelled: false, answers });
  if (Buffer.byteLength(text) <= DEFAULT_MAX_BYTES) return { text };

  const compact: { answer?: string; optionIndex?: number; note?: string }[] = [];
  const message = "Answers in question order. optionIndex is one-based. Full answers are in the tool result details.";
  const warning = " Do not finalize or guess omitted decisions. Wait for the user to summarize the remaining answers.";
  const envelope = { cancelled: false, totalAnswers: answers.length, answers: compact, truncated: false, message };
  let remaining = DEFAULT_MAX_BYTES - Buffer.byteLength(JSON.stringify({ ...envelope, message: message + warning }));
  for (const { answer, optionIndex, note } of answers) {
    const item = optionIndex === undefined ? { answer, note } : { optionIndex, note };
    const bytes = Buffer.byteLength(JSON.stringify(item)) + (compact.length ? 1 : 0);
    if (bytes > remaining) break;
    compact.push(item);
    remaining -= bytes;
  }
  if (compact.length === answers.length) return { text: JSON.stringify(envelope) };
  return {
    text: JSON.stringify({ ...envelope, truncated: true, message: message + warning }),
    shownAnswers: compact.length,
  };
}

export function planModeQuestionAnswered(questions: PlanModeQuestion[], answers: PlanModeQuestionAnswer[]) {
  const { text, shownAnswers } = answerOutput(answers);
  return {
    content: [{ type: "text" as const, text }],
    details: { cancelled: false as const, questions, answers, ...(shownAnswers === undefined ? {} : { shownAnswers }) },
    ...(shownAnswers === undefined ? {} : { terminate: true }),
  };
}

export function planModeQuestionCancelled(
  questions: PlanModeQuestion[],
  reason: PlanModeQuestionReason,
  message: string,
) {
  return {
    content: questionContent({ cancelled: true, reason, message }),
    details: { cancelled: true, reason, questions } satisfies PlanModeQuestionDetails,
  };
}

function planModeQuestionFailed(questions: PlanModeQuestion[], reason: QuestionFailure) {
  const message =
    reason === "questionnaire_failed"
      ? "The Plan-mode questionnaire failed. No user decision was recorded."
      : "The Plan-mode questionnaire returned an empty or invalid answer.";
  return {
    isError: true,
    content: questionContent({ reason, message }),
    details: { reason, questions },
  };
}

function questionContent(
  payload:
    | { cancelled: true; reason: PlanModeQuestionReason; message: string }
    | { reason: QuestionFailure; message: string },
) {
  return [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringField(value: unknown) {
  return typeof value === "string" ? value.trim() : undefined;
}
