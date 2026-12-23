import {
  DEFAULT_MAX_BYTES as MAX_MODEL_TEXT_BYTES,
  DEFAULT_MAX_LINES as MAX_MODEL_TEXT_LINES,
} from "@earendil-works/pi-coding-agent";
import { TRUNCATION_MARKER, truncateText } from "./bounded-text.js";
import { sanitizeTerminalText } from "./message-broker.js";

export { MAX_MODEL_TEXT_BYTES, MAX_MODEL_TEXT_LINES };

export function requireBoundedModelText(text: string, label: string): string {
  const result = sanitizeTerminalText(text);
  if (Buffer.byteLength(result, "utf8") > MAX_MODEL_TEXT_BYTES) {
    throw new Error(`${label} exceeds Pi's ${MAX_MODEL_TEXT_BYTES}-byte model-text limit.`);
  }
  if (result.split("\n").length > MAX_MODEL_TEXT_LINES) {
    throw new Error(`${label} exceeds Pi's ${MAX_MODEL_TEXT_LINES}-line model-text limit.`);
  }
  return result;
}

export function truncateModelText(text: string): string {
  let result = truncateText(sanitizeTerminalText(text), MAX_MODEL_TEXT_BYTES).text;
  const lines = result.split("\n");
  if (lines.length > MAX_MODEL_TEXT_LINES) {
    result = `${lines.slice(0, MAX_MODEL_TEXT_LINES - 1).join("\n")}\n${TRUNCATION_MARKER}`;
  }
  return result;
}

export function modelVisibleJson(value: unknown, options: { prefix?: string; indent?: number } = {}): string {
  return truncateModelText(`${options.prefix ?? ""}${JSON.stringify(value, null, options.indent)}`);
}
