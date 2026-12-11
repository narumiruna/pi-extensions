import type { MarkdownTransformContext, Theme } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, stripTerminalSequences, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { createTableLayouts, type TableHit } from "./table-layout.js";

const rectangle = Symbol("table rectangle");

interface Point {
  row: number;
  col: number;
  scrollView?: object;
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

interface MouseReport {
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
  hit: TableHit;
  read(row: number): string;
  columns: number;
  rows: number;
  resized?: boolean;
}

function pointInTranscript(point: Point | undefined): point is Point {
  return Boolean(point?.scrollView && Number.isSafeInteger(point.row) && Number.isSafeInteger(point.col));
}

export function createTableSelection(reference: TUI, theme: Theme, codeBlockIndent: string | undefined) {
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

  const layouts = createTableLayouts(theme, codeBlockIndent);
  const original = {
    mouse: host.handleSelectionMouseEvent.bind(host),
    bounds: host.getSelectionBounds.bind(host),
    columns: host.getSelectionColumns.bind(host),
    text: host.getActiveSelectionText.bind(host),
  };
  let press: Press | undefined;
  let disposed = false;

  function selected(): { bounds: Range | undefined; text?: () => string } {
    const bounds = original.bounds();
    const target = press;
    if (!target || disposed || host.selectionAnchor !== target.point) return { bounds };
    target.resized ||= tui.terminal.columns !== target.columns || tui.terminal.rows !== target.rows;
    if (target.resized) return { bounds: undefined };
    if (!bounds) return { bounds };
    if (!layouts.current(target.hit, target.read)) return { bounds: undefined };
    if (tui.hasOverlay() || !pointInTranscript(bounds.start) || !pointInTranscript(bounds.end)) return { bounds };
    const end = bounds.start === target.point ? bounds.end : bounds.end === target.point ? bounds.start : undefined;
    if (!end || end.scrollView !== target.point.scrollView) return { bounds };
    const focus = layouts.cell(target.hit, target.read, end.row, end.col);
    if (!focus) return { bounds };
    const firstRow = Math.min(target.hit.row, focus.row);
    const lastRow = Math.max(target.hit.row, focus.row);
    const firstColumn = Math.min(target.hit.column, focus.column);
    const lastColumn = Math.max(target.hit.column, focus.column);
    const { grid, left, top } = target.hit;
    const firstLine = grid.rows[firstRow].first;
    const lastLine = grid.rows[lastRow].last;
    if (!layouts.matchesLines(target.hit, target.read, firstLine, lastLine)) return { bounds: undefined };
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
      if (primaryPress) press = undefined;
      original.mouse(event);
      if (!primaryPress || disposed || tui.hasOverlay() || host.selectionGranularity !== "character") return;
      const point = host.selectionAnchor;
      if (!pointInTranscript(point)) return;
      const read = (row: number) => host.getSelectionSourceLine({ ...point, row });
      const hit = layouts.hitAt(read, point.row, point.col);
      if (hit) press = { point, hit, read, columns: tui.terminal.columns, rows: tui.terminal.rows };
    },
    getSelectionBounds() {
      return selected().bounds;
    },
    getSelectionColumns(line, row, range, min = 0, max = visibleWidth(line)) {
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
      return layouts.transform(source, context, tui.terminal.columns);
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
      layouts.clear();
    },
  };
}
