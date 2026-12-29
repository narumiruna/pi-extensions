import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { sanitizeTerminalText } from "./message-broker.js";

export function sanitizeSubagentDisplayText(value: string): string {
  const text = value.replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Strip untrusted terminal sequences before display.
    /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|(?:\u001b[\]PX^_]|[\u0090\u0098\u009d-\u009f])[^\u0007\u001b\u0080-\u009f]*(?:\u0007|\u001b\\|\u009c)|\u001b[ -/]*[0-~]/gu,
    "",
  );
  return sanitizeTerminalText(text.replace(/\p{Bidi_Control}/gu, ""))
    .replace(/\s+/gu, " ")
    .trim();
}

export function labelSuffix(label: string, labelIndex: unknown): string {
  if (typeof labelIndex !== "number" || !Number.isSafeInteger(labelIndex) || labelIndex < 2) return "";
  const suffix = ` (${labelIndex})`;
  return label.endsWith(suffix) ? suffix : "";
}

export function fitLabel(label: string, width: number, labelIndex?: unknown): string {
  const suffix = labelSuffix(label, labelIndex);
  if (suffix && width > suffix.length && visibleWidth(label) > width) {
    return stripTerminalSequences(truncateToWidth(label.slice(0, -suffix.length), width - suffix.length, "…")) + suffix;
  }
  return stripTerminalSequences(truncateToWidth(label, width, "…"));
}

export function formatDuration(ms: number): string {
  return formatSeconds(Math.floor(ms / 1_000));
}

export function formatSeconds(value: number): string {
  if (value < 60) return `${formatNumber(value)}s`;
  const wholeSeconds = Math.floor(value);
  const hours = Math.floor(wholeSeconds / 3_600);
  const minutes = Math.floor((wholeSeconds % 3_600) / 60);
  const seconds = wholeSeconds % 60;
  if (hours > 0) return `${hours}h${minutes > 0 ? ` ${minutes}m` : ""}`;
  return `${minutes}m${seconds > 0 ? ` ${seconds}s` : ""}`;
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/u, "").replace(/\.$/u, "");
}
