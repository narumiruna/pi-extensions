import { createHmac, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { getMarkdownTheme, type MarkdownTransformContext, type Theme } from "@earendil-works/pi-coding-agent";
import {
  type DefaultTextStyle,
  Markdown,
  Marked,
  sliceByColumn,
  stripTerminalSequences,
  type Tokens,
  visibleWidth,
} from "@earendil-works/pi-tui";

const parser = new Marked();
const markerOpen = "\x1b]8;id=pi-inline-table-";
const marker = new RegExp(`${markerOpen.replace("]", "\\]")}([a-f0-9]{64});\x07`);
const maxProbeWidth = 4096;

interface TableRow {
  first: number;
  last: number;
  values: string[];
}

interface Grid {
  edges: number[];
  lines: string[];
  rows: TableRow[];
}

interface Insertion {
  index: number;
  id: string;
  rows: number;
  columns: number;
  probeWidth: number;
}

export interface TableHit {
  grid: Grid;
  top: number;
  left: number;
  row: number;
  column: number;
}

type ReadLine = (row: number) => string;

function tableId(line: string): string | undefined {
  return marker.exec(line)?.[1];
}

function matchesOriginal(line: string, original: string, color?: (text: string) => string): boolean {
  if (line.replace(marker, "") === original) return true;
  const match = marker.exec(line);
  const styledMarker = match && color?.(match[0]);
  return Boolean(styledMarker && line.replace(styledMarker, "") === original);
}

function cleanLine(line: string): string {
  return stripTerminalSequences(line).trimEnd();
}

function tableGrids(lines: readonly string[], candidates: ReadonlyMap<string, Insertion>): Map<string, Grid> {
  const found = new Map<string, Grid>();
  for (let index = 1; index < lines.length; index++) {
    const id = tableId(lines[index]);
    if (!id) continue;
    const candidate = candidates.get(id);
    if (!candidate || found.has(id)) continue;
    const grid = readGrid(lines, index - 1, candidate);
    if (grid) found.set(id, grid);
  }
  return found;
}

function readGrid(lines: readonly string[], start: number, candidate: Insertion): Grid | undefined {
  const top = cleanLine(lines[start]);
  if (!/^┌─{3,}(?:┬─{3,})*┐$/.test(top)) return;
  const edges = [0, ...Array.from(top.matchAll(/[┬┐]/g), ({ index }) => index)];
  if (edges.length !== candidate.columns + 1) return;
  const separator = top.replace("┌", "├").replaceAll("┬", "┼").replace("┐", "┤");
  const bottom = top.replace("┌", "└").replaceAll("┬", "┴").replace("┐", "┘");
  const grid: Grid = { edges, lines: [top], rows: [] };
  let first = 1;
  let values: string[] | undefined;
  for (let index = start + 1; index < lines.length; index++) {
    const line = cleanLine(lines[index]);
    const offset = index - start;
    grid.lines.push(line);
    if (line === separator || line === bottom) {
      if (!values) return;
      grid.rows.push({ first, last: offset - 1, values });
      if (line === bottom) return grid.rows.length === candidate.rows ? grid : undefined;
      first = offset + 1;
      values = undefined;
      continue;
    }
    if (visibleWidth(line) !== top.length || edges.some((column) => sliceByColumn(line, column, 1, true) !== "│"))
      return;
    values ??= edges.slice(1).map((right, column) => {
      const left = edges[column] + 1;
      return sliceByColumn(line, left, right - left, true).trim();
    });
  }
}

function decorate(source: string, insertions: readonly Insertion[]): string {
  let cursor = 0;
  let result = "";
  for (const { index, id } of insertions) {
    result += `${source.slice(cursor, index)}${markerOpen}${id};\x07`;
    cursor = index;
  }
  return result + source.slice(cursor);
}

export function createTableLayouts(theme: Theme, codeBlockIndent: string | undefined) {
  const key = randomBytes(32);
  const tables = new Map<string, Grid>();
  let terminalWidth: number | undefined;

  function transform(source: string, context: MarkdownTransformContext, columns: number): string {
    if (context.isStreaming || !source.includes("|") || !source.includes("-")) return source;
    if (terminalWidth !== columns) {
      tables.clear();
      terminalWidth = columns;
    }
    const normalized = source.replace(/\r\n?/g, "\n").replaceAll("\t", "   ");
    const width = context.availableWidth;
    const candidates = new Map<string, Insertion>();
    let cursor = 0;
    for (const token of parser.lexer(normalized)) {
      const start = normalized.indexOf(token.raw, cursor);
      if (start === -1) return source;
      cursor = start + token.raw.length;
      if (token.type !== "table") continue;
      const table = token as Tokens.Table;
      if (width < 4 * table.header.length + 1) continue;
      const prefix = /^ {0,3}(?:\| *)?/.exec(table.raw)?.[0].length ?? 0;
      const id = createHmac("sha256", key)
        .update(`${context.messageId ?? ""}\0${width}\0${start}\0${table.raw}`)
        .digest("hex");
      const widths = table.header.map(({ text }) => text.length);
      for (const row of table.rows) {
        for (const [index, cell] of row.entries()) widths[index] = Math.max(widths[index], cell.text.length);
      }
      const probeWidth = widths.reduce((sum, cell) => sum + Math.max(1, 2 * cell) + 3, 1);
      candidates.set(id, {
        id,
        index: start + prefix,
        columns: table.header.length,
        rows: table.rows.length + 1,
        probeWidth,
      });
    }
    if (!candidates.size) return source;

    const user = context.messageType === "user";
    const markdownTheme = { ...getMarkdownTheme(), codeBlockIndent };
    const style: DefaultTextStyle | undefined = user
      ? { color: (text) => theme.fg("userMessageText", text), bgColor: (text) => theme.bg("userMessageBg", text) }
      : undefined;
    const options = user ? { preserveOrderedListMarkers: true, preserveBackslashEscapes: true } : undefined;
    const tagged = decorate(normalized, [...candidates.values()]);
    const original = new Markdown(source, 0, 0, markdownTheme, style, options).render(width);
    const rendered = new Markdown(tagged, 0, 0, markdownTheme, style, options).render(width);
    if (
      original.length !== rendered.length ||
      rendered.some((line, index) => !matchesOriginal(line, original[index], style?.color))
    )
      return source;

    const grids = tableGrids(rendered, candidates);
    let wideWidth = width;
    for (const [id, grid] of grids) {
      const candidate = candidates.get(id);
      if (candidate && grid.rows.some(({ first, last }) => first !== last))
        wideWidth = Math.max(wideWidth, Math.min(maxProbeWidth, candidate.probeWidth));
    }
    const unwrappedGrids =
      wideWidth > width
        ? tableGrids(new Markdown(tagged, 0, 0, markdownTheme, style, options).render(wideWidth), candidates)
        : undefined;
    const accepted: Insertion[] = [];
    for (const candidate of candidates.values()) {
      const grid = grids.get(candidate.id);
      if (!grid) continue;
      if (grid.rows.some(({ first, last }) => first !== last)) {
        const unwrapped = unwrappedGrids?.get(candidate.id);
        if (!unwrapped || unwrapped.rows.some(({ first, last }) => first !== last)) continue;
        for (const [index, row] of grid.rows.entries()) row.values = unwrapped.rows[index].values;
      }
      if (!isDeepStrictEqual(tables.get(candidate.id), grid)) tables.set(candidate.id, grid);
      accepted.push(candidate);
    }
    return accepted.length ? decorate(normalized, accepted) : source;
  }

  function matchesLines(hit: TableHit, read: ReadLine, first: number, last = first): boolean {
    const indent = " ".repeat(hit.left);
    for (let line = first; line <= last; line++) {
      if (cleanLine(read(hit.top + line)) !== indent + hit.grid.lines[line]) return false;
    }
    return true;
  }

  function current(hit: TableHit, read: ReadLine): boolean {
    const id = tableId(read(hit.top + 1));
    return Boolean(id && tables.get(id) === hit.grid && matchesLines(hit, read, 0));
  }

  function cell(hit: TableHit, read: ReadLine, row: number, column: number, allowRule = true): TableHit | undefined {
    const { grid, top, left } = hit;
    const x = column - left;
    const offset = row - top;
    const rowIndex = grid.rows.findIndex(
      ({ first, last }) => first <= offset && offset <= last + (allowRule && offset < grid.lines.length - 1 ? 1 : 0),
    );
    const columnIndex = grid.edges.findIndex((edge, index) => index > 0 && x < edge) - 1;
    if (rowIndex < 0 || columnIndex < 0 || x <= 0 || !matchesLines(hit, read, offset)) return;
    return { ...hit, row: rowIndex, column: columnIndex };
  }

  function hitAt(read: ReadLine, row: number, column: number): TableHit | undefined {
    if (!/^ *│/.test(cleanLine(read(row)))) return;
    for (let top = row - 1; top >= 0; top--) {
      const line = cleanLine(read(top));
      if (/^ *[│├]/.test(line)) continue;
      const left = /^ *(?=┌)/.exec(line)?.[0].length;
      if (left === undefined) return;
      const id = tableId(read(top + 1));
      const grid = id ? tables.get(id) : undefined;
      if (!grid || line.slice(left) !== grid.lines[0]) return;
      return cell({ grid, top, left, row: 0, column: 0 }, read, row, column, false);
    }
  }

  return { transform, hitAt, current, cell, matchesLines, clear: () => tables.clear() };
}
