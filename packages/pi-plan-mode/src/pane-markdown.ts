import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";

interface PaneLayout {
  columns: number;
  rows: number;
  overflow: boolean;
  lines: readonly string[];
}

export class PaneMarkdown {
  private readonly markdown: Markdown;
  private layout?: PaneLayout;

  constructor(text: string) {
    this.markdown = new Markdown(text, 0, 0, getMarkdownTheme());
  }

  render(columns: number) {
    return this.markdown.render(columns);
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
