import { createHmac, randomBytes } from "node:crypto";
import { getMarkdownTheme, type MarkdownTransformContext, type Theme } from "@earendil-works/pi-coding-agent";
import {
  type DefaultTextStyle,
  Markdown,
  Marked,
  stripTerminalSequences,
  type TUI,
  type TuiAltScreen,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { showFileActionMenu } from "./file-action-menu.js";
import {
  type CodeBlockCopyButtonPosition,
  type CodeBlockCopyMode,
  DEFAULT_CODE_BLOCK_COPY_BUTTON_POSITION,
} from "./settings.js";

const parser = new Marked();
const CODE_BUTTON = " 📋 ";
const PATH_MARKER_OPEN = "\x1b]8;id=pi-inline-path-";
const PATH_MARKER = new RegExp(`${PATH_MARKER_OPEN.replace("]", "\\]")}([a-f0-9]{64});\x07`, "g");
const OSC8_CLOSE = "\x1b]8;;\x07";
const COPY_DELAY = 501;
const MARKER_OPEN = "\x1b]8;id=pi-inline-code-";
const MARKER_CLOSE = "\x1b]8;id=pi-inline-code-end;\x07";
const RESET_FG = "\x1b[39m";
const MARKER = new RegExp(
  String.raw`${MARKER_OPEN.replace("]", "\\]")}([a-f0-9]{64})-(\d+)-([cbr])-(\d+)-(\d+);\x07${RESET_FG.replace("[", "\\[")}`,
);
const SGR = "\x1b[<";
const PRIMARY = /^(0|3|32);(\d+);(\d+)([Mm])$/;
const POINTER_MOTION = /^35;\d+;\d+M$/;

type CopyKind = "code" | "path";

interface Gesture {
  id: string;
  renderer: object;
  file: boolean;
  released: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

function fullscreen(tui: TUI): TuiAltScreen | undefined {
  const viewport = tui as TuiAltScreen;
  return tui.mode === "fullscreen" &&
    typeof viewport.getScreenLines === "function" &&
    typeof viewport.hasActiveSelection === "function" &&
    typeof viewport.viewportTop === "number"
    ? viewport
    : undefined;
}

function fencedText(raw: string, text: string): string | undefined {
  if (!text.trim() || /(?![\n\t])\p{Cc}/u.test(raw)) return;
  const opening = /^ {0,3}(`{3,}|~{3,})[^\n]*\n/.exec(raw)?.[1];
  const finalLine = raw.replace(/\n$/u, "").split("\n").at(-1) ?? "";
  const closing = /^ {0,3}(`{3,}|~{3,}) *$/.exec(finalLine)?.[1];
  if (opening && closing && closing[0] === opening[0] && closing.length >= opening.length) return text;
}

function codePositions(source: string): Map<number, string> {
  const positions = new Map<number, string>();
  let cursor = 0;
  for (const token of parser.lexer(source)) {
    const start = source.indexOf(token.raw, cursor);
    if (start === -1) return new Map();
    cursor = start + token.raw.length;
    if (token.type === "code") positions.set(start, token.raw);
  }
  return positions;
}

function markedRow(
  id: string,
  index: number,
  kind: "c" | "b" | "r",
  line: string,
  bounds?: readonly [number, number],
): string {
  const text = stripTerminalSequences(line);
  const [left, right] = bounds ?? [visibleWidth(text.match(/^\s*/u)?.[0] ?? ""), visibleWidth(text.trimEnd())];
  const escaped = line.replaceAll("<!--", `<${MARKER_CLOSE}!--`);
  return `<!-- -->${MARKER_OPEN}${id}-${index}-${kind}-${left}-${right};\x07${RESET_FG}${escaped}${MARKER_CLOSE}`;
}

function withoutMarker(
  line: string,
  marker: RegExpExecArray,
  foreground: { prefix: string; suffix: string },
): string | undefined {
  let before = line.slice(0, marker.index);
  let after = line.slice(marker.index + marker[0].length);
  if (!before.endsWith(foreground.prefix)) return;
  before = before.slice(0, before.length - foreground.prefix.length);
  const closeAt = after.lastIndexOf(MARKER_CLOSE);
  if (closeAt === -1 || !after.startsWith(foreground.suffix, closeAt + MARKER_CLOSE.length)) return;
  after = after.slice(0, closeAt) + after.slice(closeAt + MARKER_CLOSE.length + foreground.suffix.length);
  return before + after.replaceAll(MARKER_CLOSE, "");
}

export function createTranscriptCopy(
  tui: TUI,
  theme: Theme,
  codeBlockIndent: string | undefined,
  write: (text: string) => Promise<void>,
  notify: (success: boolean, kind: CopyKind) => void,
  getViewer?: (href: string) => (() => void) | undefined,
) {
  let menu: ReturnType<typeof showFileActionMenu>;
  const key = randomBytes(32);
  const sources = new Map<string, string>();
  const paths = new Map<string, { href: string; icon: string }>();
  let mode: CodeBlockCopyMode = "off";
  let buttonPosition: CodeBlockCopyButtonPosition = DEFAULT_CODE_BLOCK_COPY_BUTTON_POSITION;
  let generation = 0;
  let disposed = false;
  let writing = false;
  let gesture: Gesture | undefined;

  function clearGesture(): void {
    clearTimeout(gesture?.timer);
    gesture = undefined;
  }

  function dismissMenu() {
    clearGesture();
    menu?.dismiss();
  }

  function resetLayout(): void {
    generation++;
    dismissMenu();
    sources.clear();
    paths.clear();
    if (!disposed && fullscreen(tui)) {
      tui.invalidate();
      tui.requestRender();
    }
  }

  function setMode(next: CodeBlockCopyMode): void {
    if (next === mode) return;
    mode = next;
    resetLayout();
  }

  function setButtonPosition(next: CodeBlockCopyButtonPosition): void {
    if (next === buttonPosition) return;
    buttonPosition = next;
    if (mode === "button") resetLayout();
  }

  function canDecorate(context: MarkdownTransformContext): boolean {
    return (
      !disposed &&
      !context.isStreaming &&
      (context.messageType === "assistant" || context.messageType === "user") &&
      Boolean(fullscreen(tui))
    );
  }

  function renderPathButton(href: string, icon: string, context: MarkdownTransformContext): string {
    if (!canDecorate(context) || !href.isWellFormed() || !(context.availableWidth >= visibleWidth(icon))) return "";
    const id = createHmac("sha256", key).update(`${generation}\0${href}`).digest("hex");
    paths.set(id, { href, icon });
    return `${OSC8_CLOSE}${theme.fg("text", icon)}${PATH_MARKER_OPEN}${id};\x07`;
  }

  function transform(source: string, context: MarkdownTransformContext): string {
    if (mode === "off" || !canDecorate(context) || (!source.includes("```") && !source.includes("~~~"))) return source;
    const width = context.availableWidth;
    const buttonWidth = visibleWidth(CODE_BUTTON);
    if (!(width >= (mode === "button" ? buttonWidth : 1))) return source;
    const buttonStart = buttonPosition === "right" ? Math.max(0, width - buttonWidth - 1) : 0;
    const buttonEnd = buttonStart + buttonWidth;
    const button = mode === "button" ? " ".repeat(buttonStart) + theme.fg("text", CODE_BUTTON) : undefined;
    const normalized = source.replace(/\r\n?/g, "\n");
    const tokens = parser.lexer(normalized);
    const expanded = normalized.includes("\t") ? codePositions(normalized.replaceAll("\t", "   ")) : undefined;
    const markdownTheme = { ...getMarkdownTheme(), codeBlockIndent };
    const color = (content: string) => theme.fg("userMessageText", content);
    const user = context.messageType === "user";
    const style: DefaultTextStyle | undefined = user
      ? {
          color,
          bgColor: (content) => theme.bg("userMessageBg", content),
        }
      : undefined;
    const foreground = user ? color("\0").split("\0") : ["", ""];
    const options = user ? { preserveOrderedListMarkers: true, preserveBackslashEscapes: true } : undefined;
    const accepted = new Map<string, string>();
    let cursor = 0;
    let expandedOffset = 0;
    let copied = 0;
    let output = "";
    let markedRows = 0;
    for (const [index, token] of tokens.entries()) {
      const start = normalized.indexOf(token.raw, cursor);
      if (start === -1) return source;
      let displayStart = start;
      if (expanded) {
        expandedOffset += 2 * (normalized.slice(cursor, start).match(/\t/g)?.length ?? 0);
        displayStart += expandedOffset;
        expandedOffset += 2 * (token.raw.match(/\t/g)?.length ?? 0);
      }
      cursor = start + token.raw.length;
      if (token.type !== "code" || (expanded && expanded.get(displayStart) !== token.raw.replaceAll("\t", "   ")))
        continue;
      const text = fencedText(token.raw, token.text);
      if (text === undefined) continue;
      const id = createHmac("sha256", key).update(`${generation}\0${start}\0${text}`).digest("hex");
      const rows = new Markdown(token.raw, 0, 0, markdownTheme).render(width);
      const stamped = rows.map((line, row) => markedRow(id, row, mode === "click" ? "c" : "r", line));
      if (button !== undefined) stamped.push(markedRow(id, rows.length, "b", button, [buttonStart, buttonEnd]));
      output += normalized.slice(copied, start) + stamped.join("\n");
      if (tokens[index + 1] && tokens[index + 1].type !== "space") {
        output += token.raw.endsWith("\n") ? "\n\n" : "\n";
      }
      copied = cursor;
      markedRows += stamped.length;
      accepted.set(id, text);
    }
    if (!markedRows) return source;
    output += normalized.slice(copied);
    const original = new Markdown(source, 0, 0, markdownTheme, style, options).render(width);
    const decorated = new Markdown(output, 0, 0, markdownTheme, style, options).render(width);
    let count = 0;
    let originalRow = 0;
    for (const line of decorated) {
      const marker = MARKER.exec(line);
      if (!marker) {
        if (line !== original[originalRow++]) return source;
        continue;
      }
      if (!accepted.has(marker[1])) return source;
      count++;
      const clean = withoutMarker(line, marker, { prefix: foreground[0], suffix: foreground[1] });
      if (marker[3] === "b") {
        if (clean === undefined || stripTerminalSequences(clean).trim() !== CODE_BUTTON.trim()) return source;
      } else if (clean === undefined || clean !== original[originalRow++]) return source;
    }
    if (count !== markedRows || originalRow !== original.length) return source;
    for (const [id, text] of accepted) sources.set(id, text);
    return output;
  }

  function target(x: number, y: number, allowOverlay = false) {
    const viewport = fullscreen(tui);
    if (
      !viewport ||
      (!allowOverlay && viewport.hasOverlay()) ||
      x < 0 ||
      y < 0 ||
      x >= viewport.terminal.columns ||
      y >= viewport.terminal.rows
    )
      return;
    const line = viewport.getScreenLines()[y] ?? "";
    const location = `${y}:${viewport.terminal.columns}:${viewport.terminal.rows}:${viewport.viewportTop}`;
    for (const match of line.matchAll(PATH_MARKER)) {
      const path = paths.get(match[1]);
      if (!path) continue;
      const before = line.slice(0, match.index);
      const end = visibleWidth(before);
      const start = end - visibleWidth(path.icon);
      if (x < start || x >= end || !stripTerminalSequences(before).endsWith(path.icon)) continue;
      const file = path.icon === "📄";
      const column = file ? start : `${start}:${x}`;
      return {
        text: path.href,
        file,
        col: start,
        viewport,
        id: `path:${match[1]}:${column}:${location}`,
        kind: "path" as const,
        delayed: false,
      };
    }
    if (mode === "off") return;
    const match = MARKER.exec(line);
    if (!match || match[3] !== (mode === "click" ? "c" : "b")) return;
    const text = sources.get(match[1]);
    if (text === undefined) return;
    const start = visibleWidth(line.slice(0, match.index));
    if (x < start + Number(match[4]) || x >= start + Number(match[5])) return;
    return {
      text,
      viewport,
      file: false as const,
      id: `code:${match[1]}:${match[2]}:${x}:${location}`,
      kind: "code" as const,
      delayed: mode === "click",
    };
  }

  function beginFilePress(x: number, y: number, dismissPreview: () => void) {
    const hit = target(x, y, true);
    if (!hit?.file) return;
    if (hit.viewport.hasOverlay()) dismissPreview();
    if (hit.viewport.hasOverlay()) return;
    const renderer = tui.valueOf();
    return (col: number, row: number) => tui.valueOf() === renderer && target(col, row)?.id === hit.id;
  }

  async function copy(text: string, kind: CopyKind): Promise<void> {
    if (writing || disposed) return;
    const active = generation;
    writing = true;
    let success = false;
    try {
      await write(text);
      success = true;
    } catch {
      success = false;
    } finally {
      writing = false;
    }
    if (disposed || active !== generation) return;
    const viewport = fullscreen(tui);
    if (!viewport) return;
    if (success && typeof viewport.flash === "function") viewport.flash("Copied!");
    else notify(success, kind);
  }

  function observe(input: string): void {
    if (disposed) return;
    const mouse = input.startsWith(SGR) ? input.slice(SGR.length) : "";
    if (menu) {
      menu.observe(mouse);
      return;
    }
    if (gesture?.released && (gesture.file || gesture.timer) && POINTER_MOTION.test(mouse)) return;
    const report = PRIMARY.exec(mouse);
    const drag = report?.[1] === "32";
    if (!report || (report[1] === "3" && report[4] !== "m") || (drag && (!gesture?.file || report[4] !== "M"))) {
      clearGesture();
      return;
    }
    const x = Number(report[2]) - 1;
    const y = Number(report[3]) - 1;
    const current = target(x, y);
    if (!drag && report[4] === "M") {
      clearGesture();
      if (current) {
        gesture = {
          id: current.id,
          renderer: tui.valueOf(),
          file: current.file,
          released: false,
        };
      }
      return;
    }
    const original = gesture;
    if (!original || original.released || original.id !== current?.id || original.renderer !== tui.valueOf()) {
      clearGesture();
      return;
    }
    if (drag) return;
    original.released = true;
    const activate = () => {
      if (gesture !== original) return;
      gesture = undefined;
      if (disposed || tui.valueOf() !== original.renderer) return;
      const fresh = target(x, y);
      if (!fresh || fresh.id !== original.id || fresh.viewport.hasActiveSelection()) return;
      const open = fresh.file && getViewer?.(fresh.text);
      if (!open) return void copy(fresh.text, fresh.kind);
      menu = showFileActionMenu(fresh.viewport, theme, {
        col: fresh.col,
        row: y,
        copy: () => void copy(fresh.text, "path"),
        open,
        isCurrent: () => !disposed && tui.valueOf() === original.renderer && target(x, y, true)?.id === original.id,
        onClose: () => {
          menu = undefined;
        },
      });
    };
    if (current.delayed) original.timer = setTimeout(activate, COPY_DELAY);
    else queueMicrotask(activate);
  }

  return {
    setMode,
    setButtonPosition,
    renderPathButton,
    beginFilePress,
    transform,
    observe,
    clearGesture,
    dismissMenu,
    validateMenu() {
      if (menu) queueMicrotask(menu.validate);
    },
    dispose() {
      disposed = true;
      generation++;
      dismissMenu();
      sources.clear();
      paths.clear();
    },
  };
}
