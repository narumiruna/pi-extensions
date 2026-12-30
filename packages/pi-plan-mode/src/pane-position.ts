import * as tuiCore from "@earendil-works/pi-tui";

interface Paragraph {
  start: number;
  text: string;
  ends: number[];
  heading?: string;
  section?: string;
}

export interface PanePosition {
  top: number;
  text: string;
  leadingRows: number;
  hiddenCharacters: number;
  repeated: boolean;
  section?: string;
  before?: string;
  after?: string;
  headings: string[];
}

function compact(text: string) {
  return text.replace(/\s+/gu, "");
}

function paragraphs(source: string, lines: readonly string[]) {
  const depths = new Map<string, number[]>();
  if (typeof tuiCore.Marked === "function") {
    for (const token of new tuiCore.Marked().lexer(source).reverse()) {
      if (token.type !== "heading") continue;
      const prefix = token.depth >= 3 ? "#".repeat(token.depth) : "";
      const title = prefix + compact(token.text).replace(/[*`~_]/gu, "");
      const levels = depths.get(title);
      if (levels) levels.push(token.depth);
      else depths.set(title, [token.depth]);
    }
  }
  const sourceLines = new Set(source.split("\n").map((line) => line.trim()));
  const blocks: Paragraph[] = [];
  let block: Paragraph | undefined;
  for (const [row, line] of lines.entries()) {
    const value = tuiCore.stripTerminalSequences(line).trim();
    if (!value) {
      block = undefined;
      continue;
    }
    const completeLine = sourceLines.has(value);
    if (!block || completeLine || /^(?:[-*+]|\d+[.)])\s/u.test(value)) {
      block = { start: row, text: "", ends: [] };
      blocks.push(block);
    }
    block.text += compact(value);
    block.ends.push(block.text.length);
    if (completeLine) block = undefined;
  }
  const path: { depth: number; title: string }[] = [];
  let section: string | undefined;
  for (const block of blocks) {
    const depth = depths.get(block.text.replace(/[*`~_]/gu, ""))?.pop();
    if (depth) {
      while ((path.at(-1)?.depth ?? 0) >= depth) path.pop();
      path.push({ depth, title: block.text });
      section = JSON.stringify(path);
      block.heading = section;
    }
    block.section = section;
  }
  return blocks;
}

export function capturePosition(
  source: string,
  lines: readonly string[],
  top: number,
  height: number,
): PanePosition | undefined {
  const blocks = paragraphs(source, lines);
  const index = blocks.findIndex((block) => block.start + block.ends.length > top);
  const block = blocks[index];
  if (!block || block.start >= top + height) return;
  return {
    top,
    text: block.text,
    repeated: blocks.some((other) => other !== block && other.text === block.text),
    leadingRows: Math.max(0, block.start - top),
    hiddenCharacters: block.ends[top - block.start - 1] ?? 0,
    section: block.section,
    before: blocks[index - 1]?.text,
    after: blocks[index + 1]?.text,
    headings: blocks
      .slice(0, index)
      .flatMap((block) => block.heading ?? [])
      .reverse(),
  };
}

export function positionRow(source: string, lines: readonly string[], position: PanePosition) {
  const blocks = paragraphs(source, lines);
  const headings = new Map<string, number | undefined>();
  const matches: number[] = [];
  for (const [index, block] of blocks.entries()) {
    if (block.heading) headings.set(block.heading, headings.has(block.heading) ? undefined : block.start);
    if (block.text === position.text) matches.push(index);
  }
  const repeated = position.repeated || matches.length > 1;
  let best: Paragraph | undefined;
  let bestScore = repeated ? 0 : -1;
  for (const index of matches) {
    const block = blocks[index];
    if (repeated && block.section !== position.section) continue;
    const score =
      Number(position.section !== undefined && block.section === position.section) +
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
    const row = headings.get(heading);
    if (row !== undefined) return row;
  }
  return position.top;
}
