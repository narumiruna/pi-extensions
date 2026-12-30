import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import * as tuiCore from "@earendil-works/pi-tui";

export interface PaneHeading {
  row: number;
  path: string;
  suffixes: string[];
}

function headingRows(source: string, lines: readonly string[]) {
  const rows = new Map<number, PaneHeading>();
  if (!lines.length || typeof tuiCore.Marked !== "function") return rows;
  const text = source.replace(/\r\n?/gu, "\n").replaceAll("\t", "   ");
  let marker = "\u2060";
  while (text.includes(marker)) marker += marker;
  const path: { depth: number; title: string }[] = [];
  const headings: Omit<PaneHeading, "row">[] = [];
  let cursor = 0;
  let copied = 0;
  let probe = "";
  for (const token of new tuiCore.Marked().lexer(text)) {
    const start = text.indexOf(token.raw, cursor);
    if (start < 0) return rows;
    cursor = start + token.raw.length;
    if (token.type !== "heading" || !token.text.trim()) continue;
    const prefix = /^ {0,3}(?:#{1,6} +)?/u.exec(token.raw)?.[0] ?? "";
    const offset = start + prefix.length;
    probe += text.slice(copied, offset) + marker;
    copied = offset;
    while ((path.at(-1)?.depth ?? 0) >= token.depth) path.pop();
    path.push({ depth: token.depth, title: token.text });
    headings.push({
      path: JSON.stringify(path),
      suffixes: path.map((_, i) => JSON.stringify(path.slice(i))),
    });
  }
  if (!headings.length) return rows;
  const width = tuiCore.visibleWidth(lines[0]);
  const tagged = new tuiCore.Markdown(probe + text.slice(copied), 0, 0, getMarkdownTheme()).render(width);
  if (tagged.length !== lines.length) return rows;
  for (const [row, line] of tagged.entries()) {
    if (!line.includes(marker)) continue;
    const heading = headings[rows.size];
    const visible = tuiCore.stripTerminalSequences(line.replace(marker, ""));
    if (!heading || visible !== tuiCore.stripTerminalSequences(lines[row])) return new Map<number, PaneHeading>();
    rows.set(row, { ...heading, row });
  }
  if (rows.size !== headings.length) rows.clear();
  return rows;
}

export function indexHeadings(source: string, lines: readonly string[]) {
  const rows = headingRows(source, lines);
  const exact = new Map<string, PaneHeading | undefined>();
  const unique = new Map<string, PaneHeading | undefined>();
  for (const heading of rows.values()) {
    exact.set(heading.path, exact.has(heading.path) ? undefined : heading);
    for (const suffix of heading.suffixes) unique.set(suffix, unique.has(suffix) ? undefined : heading);
  }
  for (const heading of rows.values()) {
    heading.suffixes = heading.suffixes.filter((suffix) => unique.get(suffix) === heading);
  }
  function find(previous: PaneHeading) {
    if (exact.has(previous.path)) return exact.get(previous.path);
    for (const suffix of previous.suffixes) {
      const match = unique.get(suffix);
      if (match) return match;
    }
  }
  return { rows, find };
}
