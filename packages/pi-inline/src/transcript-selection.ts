import type { MarkdownTransformContext, Theme } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, stripTerminalSequences, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { createQuoteLayouts, isQuoteBorder, type QuoteHit } from "./quote-layout.js";
import { createTableLayouts, type TableHit } from "./table-layout.js";

const rectangle = Symbol("table rectangle");
const quote = Symbol("quote selection");

interface Point {
  row: number;
  col: number;
  scrollView?: object;
  [quote]?: {
    originalColumn: number;
    left: number;
    spans: { start: number; end: number; line: string; width: number }[];
  };
  [rectangle]?: {
    originalColumn: number;
    left: number;
    right: number;
    gridLeft: number;
    gridWidth: number;
    gridLines: readonly string[];
    firstLine: number;
  };
}

interface Range {
  start: Point;
  end: Point;
}

type FileHitTest = (x: number, y: number) => boolean;

interface MouseReport {
  x: number;
  y: number;
  button: number;
  release: boolean;
}

interface NativeSelectionInternals {
  selectionAnchor?: Point;
  selectionGranularity: string;
  resetTextSelection(): void;
  handleSelectionMouseEvent(event: MouseReport): void;
  getSelectionSourceLine(point: Point): string;
  getSelectionBounds(): Range | undefined;
  getSelectionColumns(
    line: string,
    row: number,
    range: Range,
    min?: number,
    max?: number,
  ): { start: number; end: number };
  getActiveSelectionText(): string | undefined;
}

const methods = [
  "handleSelectionMouseEvent",
  "getSelectionBounds",
  "getSelectionColumns",
  "getActiveSelectionText",
] as const;

interface Press {
  point: Point;
  hit: TableHit | QuoteHit;
  read(row: number): string;
  columns: number;
  rows: number;
  resized?: boolean;
}

function pointInTranscript(point: Point | undefined): point is Point {
  return Boolean(point?.scrollView && Number.isSafeInteger(point.row) && Number.isSafeInteger(point.col));
}

export function createTranscriptSelection(
  reference: TUI,
  theme: Theme,
  codeBlockIndent: string | undefined,
  beginFilePress?: (x: number, y: number) => FileHitTest | undefined,
) {
  if (reference.mode !== "fullscreen") return;
  const tui = reference.valueOf() as TUI;
  if (tui.mode !== "fullscreen" || !Object.isExtensible(tui)) return;
  const host = tui as unknown as NativeSelectionInternals;
  if (
    typeof host.getSelectionSourceLine !== "function" ||
    typeof host.resetTextSelection !== "function" ||
    !["character", "word", "line"].includes(host.selectionGranularity) ||
    methods.some((method) => Object.hasOwn(host, method) || typeof host[method] !== "function")
  )
    return;

  const tables = createTableLayouts(theme, codeBlockIndent);
  const quotes = createQuoteLayouts();
  const original = {
    mouse: host.handleSelectionMouseEvent.bind(host),
    bounds: host.getSelectionBounds.bind(host),
    columns: host.getSelectionColumns.bind(host),
    text: host.getActiveSelectionText.bind(host),
  };
  let press: Press | undefined;
  let filePress: { point: Point; contains: FileHitTest; x: number } | undefined;
  let disposed = false;

  function quoteSelection(hit: QuoteHit, bounds: Range, read: Press["read"]) {
    const { top, left, rows, markdown } = hit;
    const first = bounds.start.row - top;
    const last = bounds.end.row - top;
    if (first < 0 || last >= rows.length) return { bounds };
    const selectedRows = rows.slice(first, last + 1);
    const startColumn = original.columns(read(bounds.start.row), bounds.start.row, bounds).start;
    const endColumn = original.columns(read(bounds.end.row), bounds.end.row, bounds).end;
    const includeLastRow = markdown && first !== last && isQuoteBorder(bounds.end.col - left, rows[last].depth);
    const spans = selectedRows.map(({ line, width, depth }, index) => {
      const body = left + depth * 2;
      const right = left + width;
      const start = index === 0 && startColumn > body ? startColumn : markdown ? left : body;
      const end = first + index === last && !includeLastRow ? Math.min(right, endColumn) : right;
      return { start, end, line, width };
    });
    return {
      bounds: {
        ...bounds,
        start: { ...bounds.start, [quote]: { originalColumn: bounds.start.col, left, spans } },
      },
      text: () => {
        let text = "";
        for (const [i, { line, depth, separator }] of selectedRows.entries()) {
          const { start, end } = spans[i];
          const from = Math.max(start - left, depth * 2);
          const length = Math.max(0, end - left - from);
          if (!length && (i === 0 || i === selectedRows.length - 1)) continue;
          const prefix = markdown && (!text || separator === "\n") ? "> ".repeat(depth) : "";
          if (text) text += separator;
          text += length ? prefix + sliceByColumn(line, from, length, true) : prefix.trimEnd();
        }
        return text || undefined;
      },
    };
  }

  function selected(): { bounds: Range | undefined; text?: () => string | undefined } {
    const bounds = original.bounds();
    const target = press;
    if (!target || disposed || host.selectionAnchor !== target.point) return { bounds };
    target.resized ||= tui.terminal.columns !== target.columns || tui.terminal.rows !== target.rows;
    if (target.resized) return { bounds: undefined };
    if (!bounds) return { bounds };
    const { hit, read } = target;
    const current =
      "grid" in hit ? tables.current(hit, read) : quotes.current(hit, read, bounds.start.row, bounds.end.row);
    if (!current) return { bounds: undefined };
    if (tui.hasOverlay() || !pointInTranscript(bounds.start) || !pointInTranscript(bounds.end)) return { bounds };
    const end = bounds.start === target.point ? bounds.end : bounds.end === target.point ? bounds.start : undefined;
    if (!end || end.scrollView !== target.point.scrollView) return { bounds };
    if (!("grid" in hit)) return quoteSelection(hit, bounds, read);
    const focus = tables.cell(hit, read, end.row, end.col);
    if (!focus) return { bounds };
    const firstRow = Math.min(hit.row, focus.row);
    const lastRow = Math.max(hit.row, focus.row);
    const firstColumn = Math.min(hit.column, focus.column);
    const lastColumn = Math.max(hit.column, focus.column);
    const { grid, left, top } = hit;
    if (firstRow === lastRow && firstColumn === lastColumn && grid.rows[firstRow].values[firstColumn] === "")
      return { bounds: undefined };
    const firstLine = grid.rows[firstRow].first;
    const lastLine = grid.rows[lastRow].last;
    if (!tables.matchesLines(hit, read, firstLine, lastLine)) return { bounds: undefined };
    return {
      bounds: {
        start: {
          ...bounds.start,
          row: top + firstLine,
          [rectangle]: {
            originalColumn: bounds.start.col,
            left: left + grid.edges[firstColumn] + 1,
            right: left + grid.edges[lastColumn + 1],
            gridLeft: left,
            gridWidth: grid.lines[0].length,
            gridLines: grid.lines,
            firstLine,
          },
        },
        end: { ...bounds.end, row: top + lastLine },
      },
      text: () =>
        grid.rows
          .slice(firstRow, lastRow + 1)
          .map(({ values }) => values.slice(firstColumn, lastColumn + 1).join("\t"))
          .join("\n"),
    };
  }

  const overrides: Pick<NativeSelectionInternals, (typeof methods)[number]> = {
    handleSelectionMouseEvent(event) {
      const primaryButton = (event.button & 3) === 0;
      const motion = (event.button & 32) !== 0;
      const primaryPress = primaryButton && !motion && !event.release;
      let contains: FileHitTest | undefined;
      if (primaryPress) {
        press = undefined;
        filePress = undefined;
        if (event.button === 0) contains = beginFilePress?.(event.x, event.y);
      } else if (filePress) {
        const continuation = event.release ? event.button === 0 || event.button === 3 : event.button === 32;
        const inside = continuation && host.selectionAnchor === filePress.point && filePress.contains(event.x, event.y);
        if (inside && !event.release) return;
        if (inside) event = { ...event, x: filePress.x };
        filePress = undefined;
      }
      original.mouse(event);
      if (!primaryPress || disposed || tui.hasOverlay() || host.selectionGranularity !== "character") return;
      const point = host.selectionAnchor;
      if (!pointInTranscript(point)) return;
      if (contains) filePress = { point, contains, x: event.x };
      const read = (row: number) => host.getSelectionSourceLine({ ...point, row });
      const hit = quotes.hitAt(read, point.row, point.col) ?? tables.hitAt(read, point.row, point.col);
      if (hit) press = { point, hit, read, columns: tui.terminal.columns, rows: tui.terminal.rows };
    },
    getSelectionBounds() {
      return selected().bounds;
    },
    getSelectionColumns(line, row, range, min = 0, max = visibleWidth(line)) {
      const selection = range.start[quote];
      if (selection) {
        const offset = range.start.col - selection.originalColumn;
        const { start, end, line: expected, width } = selection.spans[row - range.start.row];
        const frame = sliceByColumn(line, selection.left + offset, width, true);
        if (stripTerminalSequences(frame) !== sliceByColumn(expected, 0, width, true)) return { start: 0, end: 0 };
        return { start: Math.max(min, start + offset), end: Math.min(max, end + offset) };
      }
      const region = range.start[rectangle];
      if (!region) return original.columns(line, row, range, min, max);
      const screenOffset = range.start.col - region.originalColumn;
      const expected = region.gridLines[region.firstLine + row - range.start.row];
      const frameGrid = sliceByColumn(line, region.gridLeft + screenOffset, region.gridWidth, true);
      if (stripTerminalSequences(frameGrid) !== expected) return { start: 0, end: 0 };
      return { start: Math.max(min, region.left + screenOffset), end: Math.min(max, region.right + screenOffset) };
    },
    getActiveSelectionText() {
      const choice = selected();
      if (!choice.bounds) return;
      return choice.text ? choice.text() : original.text();
    },
  };

  function restore() {
    for (const method of methods) {
      if (host[method] === overrides[method]) Reflect.deleteProperty(host, method);
    }
  }
  try {
    for (const method of methods) {
      Object.defineProperty(host, method, { configurable: true, writable: true, value: overrides[method] });
    }
  } catch {
    restore();
    return;
  }

  return {
    transform(source: string, context: MarkdownTransformContext): string {
      if (disposed || reference.valueOf() !== tui) return source;
      const columns = tui.terminal.columns;
      return tables.transform(quotes.transform(source, context, columns), context, columns);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      restore();
      if (press && host.selectionAnchor === press.point) {
        host.resetTextSelection();
        tui.requestRender();
      }
      press = undefined;
      filePress = undefined;
      tables.clear();
      quotes.clear();
    },
  };
}
