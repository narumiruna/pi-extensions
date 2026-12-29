import { visibleWidth } from "@earendil-works/pi-tui";
import { sanitizeTerminalDocument } from "@narumitw/pi-tui-kit/terminal-document";

export const MAX_LABEL_LENGTH = 80;

export function previewText(text: string, limit = 512): string {
  const normalized = sanitizeTerminalDocument(text).replace(/\s+/gu, " ").trim();
  if (normalized.length <= limit) return normalized;
  const chars = Array.from(normalized.slice(0, (limit + 1) * 2));
  if (chars.length <= limit) return normalized;
  const prefix = chars
    .slice(0, limit - 1)
    .join("")
    .trimEnd();
  return `${prefix}…`;
}

export function resolveLabel(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > MAX_LABEL_LENGTH * 2 || Array.from(value).length > MAX_LABEL_LENGTH) {
    throw new Error(`Subagent label must be a string of at most ${MAX_LABEL_LENGTH} characters.`);
  }
  const label = previewText(value);
  if (!visibleWidth(label)) throw new Error("Subagent label must contain visible text.");
  return label;
}

export interface JobLabel {
  label: string;
  labelIndex?: number;
}

export function uniqueLabel(base: string, used: Set<string>): JobLabel {
  if (!used.has(base)) return { label: base };
  let labelIndex = 2;
  while (used.has(`${base} (${labelIndex})`)) labelIndex++;
  return { label: `${base} (${labelIndex})`, labelIndex };
}

const FAILURE_PREFIXES = {
  "Missing tool": "Unavailable subagent tools:",
  "Unknown model": "Subagent child model is not registered as an exact chat model.",
  "Model unavailable": "Subagent child model is unavailable as an exact chat model",
  "Output limit": "Subagent output reached the model limit.",
  "Timed out": "Subagent execution timed out.",
};

export function failureCategory(error: string | undefined): string | undefined {
  return Object.entries(FAILURE_PREFIXES).find(([, prefix]) => error?.startsWith(prefix))?.[0];
}

export function isFailureCategory(value: unknown): value is string {
  return typeof value === "string" && Object.hasOwn(FAILURE_PREFIXES, value);
}
