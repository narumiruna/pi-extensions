import { visibleWidth } from "@earendil-works/pi-tui";
import { isFillChunk, type LayoutChunk, renderChunksToAnsi, type StyledChunk } from "./style.js";

export function resolveFillLayout(layout: readonly LayoutChunk[], width: number): StyledChunk[] {
  const lines = splitLogicalLines(layout);
  const resolved: StyledChunk[] = [];
  for (const [lineIndex, line] of lines.entries()) {
    const fills = line.filter(isFillChunk);
    const fixedWidth = line.reduce(
      (total, chunk) => total + (isFillChunk(chunk) ? 0 : visibleWidth(renderChunksToAnsi([chunk]))),
      0,
    );
    const remaining = Math.max(0, width - fixedWidth);
    const base = fills.length > 0 ? Math.floor(remaining / fills.length) : 0;
    let remainder = fills.length > 0 ? remaining % fills.length : 0;
    for (const chunk of line) {
      if (!isFillChunk(chunk)) {
        resolved.push(chunk);
        continue;
      }
      const allocation = base + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder -= 1;
      resolved.push(...expandFill(chunk.pattern, allocation));
    }
    if (lineIndex < lines.length - 1) resolved.push({ text: "\n" });
  }
  return resolved;
}

function splitLogicalLines(layout: readonly LayoutChunk[]): LayoutChunk[][] {
  const lines: LayoutChunk[][] = [[]];
  for (const chunk of layout) {
    if (isFillChunk(chunk)) {
      lines.at(-1)?.push(chunk);
      continue;
    }
    const parts = chunk.text.split("\n");
    for (const [index, text] of parts.entries()) {
      if (text) lines.at(-1)?.push({ ...chunk, text });
      if (index < parts.length - 1) lines.push([]);
    }
  }
  return lines;
}

function expandFill(pattern: readonly StyledChunk[], width: number): StyledChunk[] {
  if (width <= 0) return [];
  const patternWidth = visibleWidth(renderChunksToAnsi(pattern));
  if (patternWidth <= 0) return [{ text: " ".repeat(width), style: pattern[0]?.style }];
  const repetitions = Math.floor(width / patternWidth);
  const result: StyledChunk[] = [];
  for (let index = 0; index < repetitions; index += 1) {
    result.push(...pattern.map((chunk) => ({ ...chunk })));
  }
  const remainder = width - repetitions * patternWidth;
  if (remainder > 0) result.push({ text: " ".repeat(remainder), style: pattern.at(-1)?.style });
  return result;
}
