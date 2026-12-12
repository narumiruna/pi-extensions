import { createHmac, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { getMarkdownTheme, type MarkdownTransformContext } from "@earendil-works/pi-coding-agent";
import { Markdown, Marked, stripTerminalSequences, type Token, visibleWidth } from "@earendil-works/pi-tui";

const parser = new Marked();
const markerOpen = "\x1b]8;id=pi-inline-quote-";
const marker = new RegExp(`${markerOpen.replace("]", "\\]")}([a-f0-9]{64});\x07`);
const probeBorder = "┊";
const maxProbeWidth = 4096;

interface QuoteRow {
  line: string;
  width: number;
  depth: number;
  separator: string;
}

export interface QuoteHit {
  rows: QuoteRow[];
  top: number;
  left: number;
  markdown: boolean;
}

type ReadLine = (row: number) => string;

export function isQuoteBorder(column: number, depth: number): boolean {
  return column >= 0 && column < depth * 2 && column % 2 === 0;
}

function prose(token: Token): boolean {
  if (token.type === "blockquote") return token.tokens?.every(prose) ?? false;
  return token.type === "paragraph" || token.type === "space";
}

function quoteRows(raw: string, tagged: string, context: MarkdownTransformContext): QuoteRow[] | undefined {
  const width = context.availableWidth;
  let wide = width;
  for (const line of raw.split("\n")) wide = Math.max(wide, line.length * 2 + 2);
  if (wide > maxProbeWidth || raw.includes(probeBorder)) return;

  const theme = getMarkdownTheme();
  const options = context.messageType === "user" ? { preserveBackslashEscapes: true } : undefined;
  const probe = new Markdown(
    raw,
    0,
    0,
    { ...theme, quoteBorder: () => theme.quoteBorder(`${probeBorder} `) },
    undefined,
    options,
  );
  const wrapped = probe.render(width);
  const actual = new Markdown(tagged, 0, 0, theme, undefined, options).render(width);
  if (actual.length !== wrapped.length || !actual[0]?.includes(markerOpen)) return;
  if (actual.some((line, i) => line.replace(marker, "") !== wrapped[i].replaceAll(probeBorder, "│"))) return;

  const logical = probe.render(wide).map((line) => stripTerminalSequences(line).trimEnd());
  const rows: QuoteRow[] = [];
  let index = 0;
  let remaining = "";
  for (const rendered of wrapped) {
    const line = stripTerminalSequences(rendered).trimEnd();
    const depth = line.split(probeBorder).length - 1;
    const prefix = `${probeBorder} `.repeat(depth);
    const body = line.slice(prefix.length);
    if (!depth || line !== (prefix + body).trimEnd()) return;
    let separator = "\n";
    if (!remaining) {
      const next = logical[index++];
      if (next === undefined || (next !== prefix.trimEnd() && !next.startsWith(prefix))) return;
      remaining = next.slice(prefix.length);
    } else {
      separator = /^ */.exec(remaining)?.[0] ?? "";
      remaining = remaining.slice(separator.length);
    }
    if (!remaining.startsWith(body) || (!body && remaining)) return;
    remaining = remaining.slice(body.length);
    rows.push({ line: line.replaceAll(probeBorder, "│"), width: visibleWidth(line), depth, separator });
  }
  if (!remaining && index === logical.length) return rows;
}

export function createQuoteLayouts() {
  const key = randomBytes(32);
  const quotes = new Map<string, QuoteRow[]>();
  let terminalWidth: number | undefined;

  function transform(source: string, context: MarkdownTransformContext, columns: number): string {
    if (context.isStreaming || !/^ {0,3}>/m.test(source)) return source;
    if (terminalWidth !== columns) {
      quotes.clear();
      terminalWidth = columns;
    }
    const normalized = source.replace(/\r\n?/g, "\n").replaceAll("\t", "   ");
    let cursor = 0;
    let copied = 0;
    let output = "";
    for (const token of parser.lexer(normalized)) {
      const { raw } = token;
      const start = normalized.indexOf(raw, cursor);
      if (start === -1) return source;
      cursor = start + raw.length;
      if (token.type !== "blockquote" || !prose(token)) continue;
      const prefix = /^(?: {0,3}>)+ */.exec(raw)?.[0];
      if (!prefix || !raw[prefix.length] || raw[prefix.length] === "\n") continue;
      const id = createHmac("sha256", key)
        .update(`${context.messageType}\0${context.messageId ?? ""}\0${context.availableWidth}\0${start}\0${raw}`)
        .digest("hex");
      const tagged = `${prefix}${markerOpen}${id};\x07${raw.slice(prefix.length)}`;
      const rows = quoteRows(raw, tagged, context);
      if (!rows) continue;
      if (!isDeepStrictEqual(quotes.get(id), rows)) quotes.set(id, rows);
      output += normalized.slice(copied, start) + tagged;
      copied = cursor;
    }
    return copied ? output + normalized.slice(copied) : source;
  }

  function hitAt(read: ReadLine, row: number, column: number): QuoteHit | undefined {
    if (!quotes.size) return;
    for (let top = row; top >= 0; top--) {
      const line = read(top);
      const left = /^ *(?=│)/.exec(stripTerminalSequences(line))?.[0].length;
      if (left === undefined) return;
      const id = marker.exec(line)?.[1];
      if (!id) continue;
      const rows = quotes.get(id);
      const start = rows?.[row - top];
      const x = column - left;
      if (!rows || !start || x < 0 || x >= start.width) return;
      const markdown = isQuoteBorder(x, start.depth);
      const hit = { rows, top, left, markdown };
      return current(hit, read, top, top + rows.length - 1) ? hit : undefined;
    }
  }

  function current(hit: QuoteHit, read: ReadLine, first: number, last: number): boolean {
    const id = marker.exec(read(hit.top))?.[1];
    if (!id || quotes.get(id) !== hit.rows) return false;
    const indent = " ".repeat(hit.left);
    const end = Math.min(last - hit.top, hit.rows.length - 1);
    for (let i = Math.max(first - hit.top, 0); i <= end; i++) {
      if (stripTerminalSequences(read(hit.top + i)).trimEnd() !== indent + hit.rows[i].line) return false;
    }
    return true;
  }

  return { transform, hitAt, current, clear: () => quotes.clear() };
}
