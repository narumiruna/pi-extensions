import type { Theme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink, Marked } from "@earendil-works/pi-tui";
import { cleanBadgeLabel, renderBadge } from "./badge.js";
import type { createLinkMarker } from "./external-link-marker.js";
import { classifyLinkPath } from "./filelinks.js";
import { previewImageMime } from "./image-preview.js";
import type { createWikilinks } from "./wikilinks.js";

const START =
  /(?<![![])\[\[\[([^[\]\r\n]+)\]\]\]\(|(?<![![])\[\[([^[\]\r\n]+)\]\](?![\](])|\[(?:\\[^\r\n]|[^[\]\\\r\n])+\]\(/g;
const MARKER = /(\uE000+)(\d+)\uE001/g;
const BADGE_MARKER = /\[\[(\uE000+)(\d+)\uE001\]\]/g;
const WORD_JOINER = "\u2060";
const parser = new Marked();

interface MarkupStart {
  offset: number;
  end: number;
  taggedLink?: string;
  href?: string;
  marker: string;
  badge?: string;
  linkedBadge?: string;
}

interface Replacement {
  offset: number;
  end: number;
  text: string;
}

function asCodeSpan(text: string): string {
  // Carry ANSI styling through Pi's Markdown renderer without parsing the label.
  let ticks = 1;
  for (const [run] of text.matchAll(/`+/g)) ticks = Math.max(ticks, run.length + 1);
  const fence = "`".repeat(ticks);
  return fence + text + fence;
}

function renderFileLabel(label: string, href: string, prefix: string, theme: Theme, inlineCode: boolean): string {
  const text = inlineCode
    ? (prefix ? theme.fg("mdLink", prefix) : "") + theme.fg("mdCode", label)
    : theme.fg("mdLink", prefix + label);
  return getCapabilities().hyperlinks ? hyperlink(text, href) : text;
}

function isEscaped(source: string, offset: number): boolean {
  let start = offset;
  while (source[start - 1] === "\\") start--;
  return (offset - start) % 2 === 1;
}

function nestedMarkupOffsets(markdown: string, prefix: string): Set<number> {
  const offsets = new Set<number>();
  const tagged = markdown.replace(START, (raw, linkedBadge, _badge, offset) => {
    if (markdown.charCodeAt(offset - 1) === 0x1b || isEscaped(markdown, offset)) return raw;
    const rest = linkedBadge === undefined ? raw.slice(1) : `${linkedBadge}](`;
    return `[${prefix}${offset}\uE001${rest}`;
  });
  parser.walkTokens(parser.lexer(tagged.replaceAll("\t", "   ")), (token) => {
    if (token.type !== "link" && token.type !== "image") return;
    const labelStart = token.type === "link" ? 1 : 2;
    for (const match of token.raw.matchAll(MARKER)) {
      if (match[1] === prefix && match.index > labelStart) offsets.add(Number(match[2]));
    }
  });
  return offsets;
}

function isWrappedLink(source: string, offset: number, end: number): boolean {
  return (
    offset >= 2 &&
    source.startsWith("[[", offset - 2) &&
    source.startsWith("]]", end) &&
    source[offset - 3] !== "[" &&
    source[offset - 3] !== "!" &&
    source[end + 2] !== "]" &&
    source[end + 2] !== "(" &&
    !isEscaped(source, offset - 2)
  );
}

export function renderInlineMarkup(
  markdown: string,
  root: string,
  theme: Theme,
  userMessage: boolean,
  wiki: ReturnType<typeof createWikilinks> | undefined,
  linkMarker: ReturnType<typeof createLinkMarker>,
  pathButton: (href: string, icon: string) => string,
): string {
  if (!markdown.includes("[[") && !markdown.includes("](")) return markdown;

  // Tag each occurrence so the lexer can separate prose from code, link titles, and image labels.
  let prefix = "\uE000";
  while (markdown.includes(prefix)) prefix += "\uE000";
  const starts: MarkupStart[] = [];
  const { tokenizer } = new parser.Lexer({ ...parser.defaults }).options;
  let nested: Set<number> | undefined;
  const tagged = markdown.replace(
    START,
    (raw, linkedBadge: string | undefined, badge: string | undefined, offset: number) => {
      if (markdown.charCodeAt(offset - 1) === 0x1b || isEscaped(markdown, offset)) return raw;
      const previous = starts.at(-1);
      if (previous && offset < previous.end) {
        nested ??= nestedMarkupOffsets(markdown, prefix);
        if (nested.has(offset)) return raw;
      }
      const marker = `${prefix}${starts.length}\uE001`;
      if (badge !== undefined) {
        starts.push({ offset, end: offset + raw.length, marker, badge });
        return `[[${marker}]]`;
      }
      // Present `[ [[label]] ](path)` without the inner brackets to Marked.
      const head = linkedBadge === undefined ? `[${marker}${raw.slice(1)}` : `[${marker}](`;
      const source = linkedBadge === undefined ? markdown.slice(offset) : head + markdown.slice(offset + raw.length);
      const link = tokenizer?.link(source);
      if (!link) return raw;
      const tail = link.raw.slice(linkedBadge === undefined ? raw.length : head.length);
      const end = offset + raw.length + tail.length;
      const taggedLink = (head + tail).replaceAll("\t", "   ");
      starts.push({ offset, end, marker, linkedBadge, href: link.href, taggedLink });
      return head;
    },
  );
  if (!starts.length) return markdown;

  const proseBadges = new Set<number>();
  const blocked = new Set<number>();
  const replacements = new Map<number, Replacement>();
  parser.walkTokens(parser.lexer(tagged.replaceAll("\t", "   ")), (token) => {
    if (token.type === "text" && !token.tokens && !token.escaped) {
      for (const [, marker, id] of token.raw.matchAll(BADGE_MARKER)) {
        if (marker === prefix) proseBadges.add(Number(id));
      }
      return;
    }

    if (token.type !== "link" && token.type !== "image") return;
    for (const [, marker, id] of token.raw.matchAll(MARKER)) {
      if (marker === prefix && (token.type === "image" || starts[Number(id)].badge !== undefined))
        blocked.add(Number(id));
    }
    if (token.type !== "link") return;

    const match = /^\[(\uE000+)(\d+)\uE001/.exec(token.raw);
    if (!match || match[1] !== prefix) return;
    const id = Number(match[2]);
    const start = starts[id];
    if (start?.href === undefined || token.raw !== start.taggedLink) return;
    const { href } = start;
    const target = classifyLinkPath(root, href);
    if (!token.text.startsWith(start.marker) || !target) return;
    const mark = (label: string, badge: boolean, inlineCode = false) => {
      const icon = previewImageMime(target.path) ? "🖼️" : "📄";
      const button = pathButton(href, icon);
      const text = badge
        ? renderBadge(label, theme, userMessage, href)
        : renderFileLabel(label, href, button ? "" : `${icon}\u00a0`, theme, inlineCode);
      const link = linkMarker.mark(text, href, target);
      return button ? `${button}\u00a0${link}` : link;
    };
    const { offset, end } = start;
    if (start.linkedBadge !== undefined) {
      const label = cleanBadgeLabel(start.linkedBadge);
      if (label) replacements.set(id, { offset, end, text: mark(label, true) });
      return;
    }
    const parts = token.tokens;
    if (!parts) return;
    const [marker, span] = parts;
    const code =
      parts.length === 2 && marker?.type === "text" && marker.text === start.marker && span?.type === "codespan"
        ? span.text
        : undefined;
    if (code === undefined && parts.some(({ type }) => type !== "text" && type !== "escape")) return;
    const label =
      code ??
      parts
        .map((part) => ("text" in part ? part.text : ""))
        .join("")
        .slice(start.marker.length)
        .trim();
    if (!label || /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(label)) return;
    const wrapped = isWrappedLink(markdown, offset, end);
    replacements.set(id, {
      offset: wrapped ? offset - 2 : offset,
      end: wrapped ? end + 2 : end,
      text: mark(label, wrapped, code !== undefined),
    });
  });

  let result = "";
  let cursor = 0;
  for (const [id, start] of starts.entries()) {
    if (blocked.has(id)) continue;
    let replacement = replacements.get(id);
    if (start.badge !== undefined && proseBadges.has(id)) {
      const note = wiki?.resolve(start.badge);
      const label = cleanBadgeLabel(note?.label ?? start.badge);
      if (label) {
        replacement = {
          offset: start.offset,
          end: start.end,
          text: renderBadge(label, theme, userMessage, note?.href, note?.groupId),
        };
      }
    }
    if (!replacement || replacement.offset < cursor) continue;
    result += markdown.slice(cursor, replacement.offset);
    if (result.endsWith("`")) result += WORD_JOINER;
    result += asCodeSpan(replacement.text);
    cursor = replacement.end;
    if (markdown[cursor] === "`") result += WORD_JOINER;
  }
  return result + markdown.slice(cursor);
}
