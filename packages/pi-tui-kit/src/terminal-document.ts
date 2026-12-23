import { visibleWidth } from "@earendil-works/pi-tui";
import { isControl, sanitizeTerminal } from "./terminal-sequences.js";

const TAB_SIZE = 4;
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Sanitize untrusted multiline terminal text while retaining line feeds and tabs.
 *
 * Keep raw identities and payloads separate from this presentation-only value.
 */
export function sanitizeTerminalDocument(value: string): string {
  const normalized = value.replace(/\r\n?/gu, "\n");
  return sanitizeTerminal(normalized, (codePoint) => {
    if (isControl(codePoint) && codePoint !== 0x0a && codePoint !== 0x09) return " ";
    return String.fromCodePoint(codePoint);
  });
}

/** Sanitize, expand tabs, and hard-wrap a terminal document by display-cell width. */
export function hardWrapTerminalDocument(value: string, width: number): string[] {
  if (!Number.isFinite(width) || width <= 0) return [""];
  const safeWidth = Math.max(1, Math.floor(width));
  return sanitizeTerminalDocument(value)
    .split("\n")
    .flatMap((line) => hardWrapLine(expandTabs(line), safeWidth));
}

function expandTabs(line: string): string {
  let column = 0;
  let result = "";
  for (const { segment } of graphemeSegmenter.segment(line)) {
    if (segment === "\t") {
      const count = TAB_SIZE - (column % TAB_SIZE);
      result += " ".repeat(count);
      column += count;
      continue;
    }
    result += segment;
    column += visibleWidth(segment);
  }
  return result;
}

function hardWrapLine(line: string, width: number): string[] {
  if (line.length === 0) return [""];
  const lines: string[] = [];
  let current = "";
  let currentWidth = 0;
  const flush = () => {
    lines.push(current);
    current = "";
    currentWidth = 0;
  };
  for (const { segment } of graphemeSegmenter.segment(line)) {
    const segmentWidth = visibleWidth(segment);
    if (segmentWidth > width) {
      if (current.length > 0) flush();
      lines.push("?".repeat(width));
      continue;
    }
    if (currentWidth + segmentWidth > width && current.length > 0) flush();
    current += segment;
    currentWidth += segmentWidth;
  }
  if (current.length > 0 || lines.length === 0) lines.push(current);
  return lines;
}
