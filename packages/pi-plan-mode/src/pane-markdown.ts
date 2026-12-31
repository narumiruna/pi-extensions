import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { capturePosition, type PanePosition, positionRow } from "./pane-position.js";

interface PaneLayout {
  columns: number;
  rows: number;
  overflow: boolean;
  lines: readonly string[];
}

export class PaneMarkdown {
  private readonly markdown: Markdown;
  private layout?: PaneLayout;

  constructor(private readonly text: string) {
    this.markdown = new Markdown(text, 0, 0, getMarkdownTheme());
  }

  render(columns: number) {
    return this.markdown.render(columns);
  }

  positionAt(top: number, height: number) {
    if (!this.layout || top < 0) return;
    return capturePosition(this.text, this.layout.lines, top, height);
  }

  rowOf(position: PanePosition) {
    if (!this.layout) return;
    return positionRow(this.text, this.layout.lines, position);
  }

  measure(columns: number, rows: number): PaneLayout {
    if (this.layout?.columns === columns && this.layout.rows === rows) return this.layout;
    const full = this.render(columns);
    const overflow = full.length > rows && columns > 1;
    const lines = overflow ? this.render(columns - 1) : full;
    this.layout = { columns, rows, overflow, lines };
    return this.layout;
  }
}

export function paneRange(top: number, rows: number, total: number, width: number): string {
  const first = Math.max(0, top) + 1;
  const last = Math.min(total, top + rows);
  if (last < first) return "";
  const label = `${first}–${last} / ${total}`;
  if (label.length <= width) return label;
  const compact = `${first}–${last}/${total}`;
  return compact.length <= width ? compact : "";
}
