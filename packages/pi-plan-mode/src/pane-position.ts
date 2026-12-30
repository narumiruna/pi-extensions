import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { indexHeadings, type PaneHeading } from "./pane-headings.js";

interface Paragraph {
  start: number;
  text: string;
  ends: number[];
  heading: boolean;
  section?: PaneHeading;
}

export interface PanePosition {
  top: number;
  text: string;
  leadingRows: number;
  hiddenCharacters: number;
  repeated: boolean;
  repeatedInSection: boolean;
  heading: boolean;
  section?: PaneHeading;
  before?: string;
  after?: string;
  headings: PaneHeading[];
}

function compact(text: string) {
  return text.replace(/\s+/gu, "");
}

function paragraphs(source: string, lines: readonly string[]) {
  const headings = indexHeadings(source, lines);
  let section: PaneHeading | undefined;
  const sourceLines = new Set(source.split("\n").map((line) => line.trim()));
  const blocks: Paragraph[] = [];
  let block: Paragraph | undefined;
  for (const [row, line] of lines.entries()) {
    const value = stripTerminalSequences(line).trim();
    if (!value) {
      block = undefined;
      continue;
    }
    const heading = headings.rows.get(row);
    if (heading) section = heading;
    const completeLine = sourceLines.has(value);
    if (heading || !block || completeLine || /^(?:[-*+]|\d+[.)])\s/u.test(value)) {
      block = { start: row, text: "", ends: [], section, heading: Boolean(heading) };
      blocks.push(block);
    }
    block.text += compact(value);
    block.ends.push(block.text.length);
    if (completeLine) block = undefined;
  }
  return { blocks, headings };
}

export function capturePosition(
  source: string,
  lines: readonly string[],
  top: number,
  height: number,
): PanePosition | undefined {
  const { blocks, headings } = paragraphs(source, lines);
  const index = blocks.findIndex((block) => block.start + block.ends.length > top);
  const block = blocks[index];
  if (!block || block.start >= top + height) return;
  const copies = blocks.filter(
    (other) => other !== block && other.heading === block.heading && other.text === block.text,
  );
  return {
    top,
    text: block.text,
    heading: block.heading,
    repeated: copies.length > 0,
    repeatedInSection: copies.some((other) => other.section?.path === block.section?.path),
    leadingRows: Math.max(0, block.start - top),
    hiddenCharacters: block.ends[top - block.start - 1] ?? 0,
    section: block.section,
    before: blocks[index - 1]?.text,
    after: blocks[index + 1]?.text,
    headings: [...headings.rows.values()].filter((heading) => heading.row < block.start).reverse(),
  };
}

export function positionRow(source: string, lines: readonly string[], position: PanePosition) {
  const { blocks, headings } = paragraphs(source, lines);
  const section = position.section && headings.find(position.section);
  const matches: number[] = [];
  for (const [index, block] of blocks.entries()) {
    if (block.heading === position.heading && block.text === position.text) matches.push(index);
  }
  const repeated = position.repeated || matches.length > 1;
  let best: Paragraph | undefined;
  let bestScore = repeated ? 0 : -1;
  for (const index of matches) {
    const block = blocks[index];
    const samePath = block.section?.path === position.section?.path;
    if (repeated && !samePath && (!section || block.section !== section)) continue;
    const score =
      Number(samePath && position.section !== undefined && !position.repeatedInSection) +
      Number(position.before !== undefined && blocks[index - 1]?.text === position.before) +
      Number(position.after !== undefined && blocks[index + 1]?.text === position.after);
    if (score === bestScore) best = undefined;
    if (score > bestScore) {
      bestScore = score;
      best = block;
    }
  }
  if (best) {
    const offset = best.ends.findIndex((end) => end > position.hiddenCharacters);
    return Math.max(0, best.start + offset - position.leadingRows);
  }
  for (const heading of position.headings) {
    const match = headings.find(heading);
    if (match) return match.row;
  }
  return position.top;
}
