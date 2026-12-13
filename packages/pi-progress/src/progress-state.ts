import { StringEnum } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export const TOOL_NAME = "update_progress";
export const PROGRESS_DETAILS_VERSION = 5;
export const MAX_PROGRESS_STEPS = 50;
// Losslessly accommodates the old text, separator, and reason.
export const MAX_PROGRESS_TEXT_LENGTH = 503;
const LEGACY_TEXT_LENGTH = 300;
const LEGACY_REASON_LENGTH = 200;

export const UPDATE_TODO_TOOL_NAME = "update_todo_list";
export const TODO_WIDGET_TOOL_NAME = "todo_widget";

const TODO_DETAILS_VERSION = 3;
const PREVIOUS_TODO_DETAILS_VERSION = 2;
const LEGACY_TODO_DETAILS_VERSION = 1;
const PROGRESS_STATUSES = ["pending", "in_progress", "completed", "blocked"] as const;
const NON_BLOCKED_STATUSES = ["pending", "in_progress", "completed"] as const;
const RESUBMIT_GUIDANCE = "Fix the input and resubmit the complete steps array.";

type ProgressStatus = (typeof PROGRESS_STATUSES)[number];
type PreviousTodoStatus = (typeof NON_BLOCKED_STATUSES)[number];

export interface ProgressStep {
  text: string;
  status: ProgressStatus;
}

type ProgressV4 =
  | { text: string; status: "pending" | "in_progress" | "completed" }
  | { text: string; status: "blocked"; reason: string };

export interface ProgressDetails {
  version: typeof PROGRESS_DETAILS_VERSION;
  steps: ProgressStep[];
}

type TodoV3 =
  | { step: string; status: "pending" | "in_progress" | "completed" }
  | { step: string; status: "blocked"; reason: string };

interface PreviousTodo {
  step: string;
  status: PreviousTodoStatus;
}

interface LegacyTodoItem {
  text: string;
  status: PreviousTodoStatus;
}

// JSON Schema maxLength counts code points, not the historical grapheme clusters.
// Enforce the grapheme limit in prepareArguments so migrated Unicode can be resubmitted.
const progressTextSchema = Type.String({
  minLength: 1,
  description: "A concise, action-oriented step (at most 503 grapheme clusters)",
});

export const GetProgressParameters = Type.Object({}, { additionalProperties: false });

export const ProgressParameters = Type.Object(
  {
    steps: Type.Array(
      Type.Object(
        {
          text: progressTextSchema,
          // Keep TypeBox inference in direct imports as well as Pi's Jiti compatibility view.
          status: Type.Unsafe<ProgressStatus>(
            StringEnum(PROGRESS_STATUSES, { description: "The step's current status" }),
          ),
        },
        { additionalProperties: false },
      ),
      {
        maxItems: MAX_PROGRESS_STEPS,
        description: "The complete current progress state; send an empty array to clear it",
      },
    ),
  },
  { additionalProperties: false },
);

export function prepareProgressArguments(value: unknown): { steps: ProgressStep[] } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return validateProgressArguments(value);
  }
  const input = value as Record<string, unknown>;
  if (!Array.isArray(input.steps)) return validateProgressArguments(value);

  const normalized = {
    ...input,
    steps: input.steps.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return entry;
      const step = entry as Record<string, unknown>;
      const status = step.status;
      const isNonBlockedStatus = status === "pending" || status === "in_progress" || status === "completed";
      if ((!isNonBlockedStatus && status !== "blocked") || !Object.hasOwn(step, "reason")) return entry;
      if (status === "blocked" && !isProgressV4Steps([step])) {
        rejectProgress(
          "legacy blocked input must have valid text (up to 300 characters) and a non-whitespace reason (up to 200 characters), with no unsupported fields.",
        );
      }
      const withoutReason: Record<string, unknown> = {
        ...step,
        ...(status === "blocked" ? { text: mergeBlockedText(step.text as string, step.reason as string) } : {}),
      };
      delete withoutReason.reason;
      return withoutReason;
    }),
  };
  return validateProgressArguments(normalized);
}

export function validateProgressArguments(value: unknown): { steps: ProgressStep[] } {
  if (!isRecord(value) || !hasOnlyKeys(value, ["steps"])) {
    rejectProgress("input must be an object containing only a steps array.");
  }
  if (!Array.isArray(value.steps)) rejectProgress("steps must be an array.");
  if (value.steps.length > MAX_PROGRESS_STEPS) {
    rejectProgress(`steps contains ${value.steps.length} items; the maximum is ${MAX_PROGRESS_STEPS}.`);
  }

  const steps: ProgressStep[] = [];
  const inProgressIndices: number[] = [];
  for (const [index, entry] of value.steps.entries()) {
    const item = index + 1;
    if (!isRecord(entry)) rejectProgress(`item ${item} must be an object.`);
    if (!hasOnlyKeys(entry, ["text", "status"])) {
      rejectProgress(`item ${item} contains an unsupported field.`);
    }
    if (typeof entry.text !== "string") rejectProgress(`item ${item} text must be a string.`);
    if (entry.text.trim().length === 0) {
      rejectProgress(`item ${item} text must contain non-whitespace text.`);
    }
    if (!hasMaxGraphemeLength(entry.text, MAX_PROGRESS_TEXT_LENGTH)) {
      rejectProgress(`item ${item} text exceeds ${MAX_PROGRESS_TEXT_LENGTH} characters.`);
    }
    if (!PROGRESS_STATUSES.includes(entry.status as ProgressStatus)) {
      rejectProgress(`item ${item} status must be pending, in_progress, completed, or blocked.`);
    }
    const status = entry.status as ProgressStatus;
    if (status === "in_progress") inProgressIndices.push(item);

    steps.push({ text: entry.text, status });
  }

  if (inProgressIndices.length > 1) {
    rejectProgress(`items ${inProgressIndices.join(" and ")} are in_progress; keep at most one in_progress item.`);
  }
  return { steps };
}

export function cloneProgressSteps(steps: readonly ProgressStep[]): ProgressStep[] {
  return steps.map((step) => ({ text: step.text, status: step.status }));
}

export function allProgressCompleted(steps: readonly ProgressStep[]): boolean {
  return steps.length > 0 && steps.every((step) => step.status === "completed");
}

export function reconstructProgress(entries: readonly SessionEntry[]): ProgressStep[] {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.type !== "message") continue;
    const message = entry.message;
    if (message.role !== "toolResult" || message.isError) continue;
    const saved = decodePersistedResult(message.toolName, message.details);
    if (saved !== undefined) return saved;
  }
  return [];
}

function rejectProgress(message: string): never {
  throw new Error(`Progress update rejected: ${message} ${RESUBMIT_GUIDANCE}`);
}

function decodePersistedResult(toolName: string, value: unknown): ProgressStep[] | undefined {
  if (!isRecord(value) || typeof value.version !== "number") return undefined;
  if (toolName === TOOL_NAME && value.version === PROGRESS_DETAILS_VERSION) {
    if (!hasOnlyKeys(value, ["version", "steps"]) || !isProgressSteps(value.steps)) return undefined;
    return cloneProgressSteps(value.steps);
  }
  if (toolName === TOOL_NAME && value.version === 4) {
    if (!hasOnlyKeys(value, ["version", "steps"]) || !isProgressV4Steps(value.steps)) return undefined;
    return migrateProgressV4(value.steps);
  }
  if (toolName === UPDATE_TODO_TOOL_NAME && value.version === TODO_DETAILS_VERSION) {
    if (!hasOnlyKeys(value, ["version", "todos"]) || !isTodoV3Array(value.todos)) return undefined;
    return migrateTodoV3(value.todos);
  }
  if (
    (toolName === UPDATE_TODO_TOOL_NAME || toolName === TODO_WIDGET_TOOL_NAME) &&
    value.version === PREVIOUS_TODO_DETAILS_VERSION
  ) {
    if (!hasOnlyKeys(value, ["version", "todos"]) || !isPreviousTodos(value.todos)) return undefined;
    return migratePreviousTodos(value.todos);
  }
  if (
    (toolName === UPDATE_TODO_TOOL_NAME || toolName === TODO_WIDGET_TOOL_NAME) &&
    value.version === LEGACY_TODO_DETAILS_VERSION
  ) {
    if (!hasOnlyKeys(value, ["version", "items"]) || !isLegacyTodoItems(value.items)) return undefined;
    return migrateLegacyItems(value.items);
  }
  return undefined;
}

function isProgressSteps(value: unknown): value is ProgressStep[] {
  try {
    validateProgressArguments({ steps: value });
    return true;
  } catch {
    return false;
  }
}

function isProgressV4Steps(value: unknown): value is ProgressV4[] {
  if (!Array.isArray(value) || value.length > MAX_PROGRESS_STEPS) return false;
  let inProgressCount = 0;
  for (const entry of value) {
    if (!isRecord(entry) || !hasOnlyKeys(entry, ["text", "status", "reason"])) return false;
    if (
      typeof entry.text !== "string" ||
      entry.text.trim().length === 0 ||
      !hasMaxGraphemeLength(entry.text, LEGACY_TEXT_LENGTH) ||
      !PROGRESS_STATUSES.includes(entry.status as ProgressStatus)
    ) {
      return false;
    }
    if (entry.status === "in_progress") inProgressCount += 1;
    if (entry.status === "blocked") {
      if (
        typeof entry.reason !== "string" ||
        entry.reason.trim().length === 0 ||
        !hasMaxGraphemeLength(entry.reason, LEGACY_REASON_LENGTH)
      ) {
        return false;
      }
    } else if (Object.hasOwn(entry, "reason")) {
      return false;
    }
  }
  return inProgressCount <= 1;
}

function isTodoV3Array(value: unknown): value is TodoV3[] {
  if (!Array.isArray(value) || value.length > MAX_PROGRESS_STEPS) return false;
  let inProgressCount = 0;
  for (const entry of value) {
    if (!isRecord(entry) || !hasOnlyKeys(entry, ["step", "status", "reason"])) return false;
    if (
      typeof entry.step !== "string" ||
      entry.step.trim().length === 0 ||
      !hasMaxGraphemeLength(entry.step, LEGACY_TEXT_LENGTH) ||
      !PROGRESS_STATUSES.includes(entry.status as ProgressStatus)
    ) {
      return false;
    }
    if (entry.status === "in_progress") inProgressCount += 1;
    if (entry.status === "blocked") {
      if (
        typeof entry.reason !== "string" ||
        entry.reason.trim().length === 0 ||
        !hasMaxGraphemeLength(entry.reason, LEGACY_REASON_LENGTH)
      ) {
        return false;
      }
    } else if (Object.hasOwn(entry, "reason")) {
      return false;
    }
  }
  return inProgressCount <= 1;
}

function isPreviousTodos(value: unknown): value is PreviousTodo[] {
  return hasPreviousTodoShape(value, "step");
}

function isLegacyTodoItems(value: unknown): value is LegacyTodoItem[] {
  return hasPreviousTodoShape(value, "text");
}

function hasPreviousTodoShape(value: unknown, textProperty: "step" | "text"): boolean {
  if (!Array.isArray(value) || value.length > MAX_PROGRESS_STEPS) return false;
  let inProgressCount = 0;
  for (const entry of value) {
    if (!isRecord(entry) || !hasOnlyKeys(entry, [textProperty, "status"])) return false;
    const text = entry[textProperty];
    if (
      typeof text !== "string" ||
      text.trim().length === 0 ||
      !hasMaxGraphemeLength(text, LEGACY_TEXT_LENGTH) ||
      !NON_BLOCKED_STATUSES.includes(entry.status as PreviousTodoStatus)
    ) {
      return false;
    }
    if (entry.status === "in_progress") inProgressCount += 1;
  }
  return inProgressCount <= 1;
}

function mergeBlockedText(text: string, reason: string): string {
  return `${text} — ${reason}`;
}

function migrateProgressV4(steps: readonly ProgressV4[]): ProgressStep[] {
  return steps.map((step) => ({
    text: step.status === "blocked" ? mergeBlockedText(step.text, step.reason) : step.text,
    status: step.status,
  }));
}

function migrateTodoV3(todos: readonly TodoV3[]): ProgressStep[] {
  return todos.map((todo) => ({
    text: todo.status === "blocked" ? mergeBlockedText(todo.step, todo.reason) : todo.step,
    status: todo.status,
  }));
}

function migratePreviousTodos(todos: readonly PreviousTodo[]): ProgressStep[] {
  return todos.map((todo) => ({ text: todo.step, status: todo.status }));
}

function migrateLegacyItems(items: readonly LegacyTodoItem[]): ProgressStep[] {
  return items.map((item) => ({ text: item.text, status: item.status }));
}

// Preserve the historical cluster-counting rules for both legacy decoding and current input.
export function progressTextLength(value: string): number {
  let count = 0;
  for (let index = 0; index < value.length; count++) index = nextGraphemeClusterIndex(value, index);
  return count;
}

function hasMaxGraphemeLength(value: string, maximum: number): boolean {
  let count = 0;
  let index = 0;
  while (index < value.length) {
    index = nextGraphemeClusterIndex(value, index);
    count += 1;
    if (count > maximum) return false;
  }
  return true;
}

function nextGraphemeClusterIndex(value: string, clusterStart: number): number {
  const start = value.codePointAt(clusterStart) ?? 0;
  let clusterEnd = clusterStart + codePointLength(start);
  clusterEnd = consumeGraphemeModifiers(value, clusterEnd);
  while (clusterEnd < value.length - 1 && value.codePointAt(clusterEnd) === 0x200d) {
    const next = value.codePointAt(clusterEnd + 1) ?? 0;
    clusterEnd += 1 + codePointLength(next);
    clusterEnd = consumeGraphemeModifiers(value, clusterEnd);
  }
  if (
    isBetween(start, 0x1f1e6, 0x1f1ff) &&
    clusterEnd < value.length &&
    isBetween(value.codePointAt(clusterEnd) ?? 0, 0x1f1e6, 0x1f1ff)
  ) {
    clusterEnd += codePointLength(value.codePointAt(clusterEnd) ?? 0);
  }
  return clusterEnd;
}

function consumeGraphemeModifiers(value: string, start: number): number {
  let index = start;
  while (index < value.length) {
    const point = value.codePointAt(index) ?? 0;
    if (!isCombiningMark(point) && !isBetween(point, 0xfe00, 0xfe0f)) break;
    index += codePointLength(point);
  }
  return index;
}

function isCombiningMark(value: number): boolean {
  return (
    isBetween(value, 0x0300, 0x036f) ||
    isBetween(value, 0x1ab0, 0x1aff) ||
    isBetween(value, 0x1dc0, 0x1dff) ||
    isBetween(value, 0xfe20, 0xfe2f)
  );
}

function codePointLength(value: number): number {
  return value > 0xffff ? 2 : 1;
}

function isBetween(value: number, minimum: number, maximum: number): boolean {
  return value >= minimum && value <= maximum;
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key)) && allowed.some((key) => Object.hasOwn(record, key));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
