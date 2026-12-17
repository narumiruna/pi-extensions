import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
  CURSOR_MARKER,
  decodePrintableKey,
  type Focusable,
  Key,
  type KeybindingsManager,
  matchesKey,
  renderFakeCursor,
  Text,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import { componentKeybindings } from "./components/host-input.js";
import { runCustomInteraction } from "./custom-interaction.js";
import { formatInteractionHints } from "./interaction-hints.js";
import { sanitizeTerminalText } from "./terminal-text.js";
import type { MenuCloseReason, MenuContext } from "./types.js";

type ExtensionMode = MenuContext["mode"];

export interface RunSecretInputOptions<Context extends MenuContext = ExtensionCommandContext> {
  title: string;
  required?: boolean;
  signal?: AbortSignal;
  isCurrent?(): boolean;
  onError?(ctx: Context, error: unknown): void | Promise<void>;
  onUnsupportedMode?(ctx: Context, mode: ExtensionMode): void | Promise<void>;
}

export type RunSecretInputResult =
  | { kind: "submitted"; value: string }
  | { kind: "closed"; reason: MenuCloseReason }
  | { kind: "stale" }
  | { kind: "unsupported"; mode: ExtensionMode }
  | { kind: "error"; error: unknown };

type SecretInputValue = { kind: "submitted"; value: string } | { kind: "closed"; reason: MenuCloseReason };

/** Collect one masked secret without falling back to a plaintext dialog. */
export async function runSecretInput<Context extends MenuContext = ExtensionCommandContext>(
  ctx: Context,
  options: RunSecretInputOptions<Context>,
): Promise<RunSecretInputResult> {
  const result = await runCustomInteraction<SecretInputValue, Context>(ctx, {
    signal: options.signal,
    isCurrent: options.isCurrent,
    onError: options.onError,
    onUnsupportedMode: options.onUnsupportedMode,
    create: ({ tui, theme, keybindings, complete }) => {
      const title = sanitizeTerminalText(options.title);
      const ui = ctx.ui as ExtensionCommandContext["ui"];
      const heading = new Text("", 0, 0);
      const hint = new Text("", 0, 0);
      const input = new MaskedInput(keybindings);
      let inputRow = -1;
      let renderedWidth = 0;
      const hintKeys = componentKeybindings(tui, keybindings);
      const interactionHint = formatInteractionHints(hintKeys, [
        {
          keys: hintKeys.getKeys("tui.input.submit").filter((key) => !hasControlCharacter(key)),
          label: "continue",
        },
        {
          keys: [...hintKeys.getKeys("tui.select.cancel").filter((key) => !hasControlCharacter(key)), "ctrl+c"],
          label: "cancel",
        },
      ]);
      const applyTheme = () => {
        heading.setText(theme.fg("accent", theme.bold(title)));
        hint.setText(theme.fg("dim", `${interactionHint} • Input is hidden`));
      };
      const cancel = (reason: MenuCloseReason) => complete({ kind: "closed", reason });
      const retainOwnership = () => {
        if (options.isCurrent?.() ?? true) return true;
        // complete() performs the authoritative owner check and converts this value to stale.
        complete({ kind: "closed", reason: "back" });
        return false;
      };
      const dispatchInput = (initialData: string) => {
        if (!retainOwnership()) return;
        let data: string | undefined = initialData;
        while (data) {
          if (input.isPasting || data.includes("\u001b[200~")) {
            data = input.handleInput(data);
            continue;
          }
          if (matchesKey(data, Key.ctrl("c"))) cancel("close");
          else if (keybindings.matches(data, "tui.select.cancel")) cancel("back");
          else if (keybindings.matches(data, "tui.input.submit")) {
            const value = input.getValue();
            if (options.required !== false && value.length === 0) {
              ui.notify(`${title} is required. Enter a value, or cancel.`, "warning");
            } else if (hasControlCharacter(value)) {
              ui.notify(
                `${title} contains control characters. Remove them or re-enter the value, then continue.`,
                "warning",
              );
            } else complete({ kind: "submitted", value });
          } else input.handleInput(data);
          data = undefined;
        }
        tui.requestRender();
      };
      applyTheme();
      return {
        get focused() {
          return input.focused;
        },
        set focused(value: boolean) {
          input.focused = value;
        },
        render(width: number) {
          const safeWidth = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
          if (safeWidth === 0) {
            inputRow = -1;
            renderedWidth = 0;
            return [];
          }
          const headingLines = heading.render(safeWidth);
          inputRow = headingLines.length;
          renderedWidth = safeWidth;
          return [...headingLines, ...input.render(safeWidth), ...hint.render(safeWidth)].map((line) =>
            truncateToWidth(line, safeWidth),
          );
        },
        invalidate() {
          inputRow = -1;
          renderedWidth = 0;
          applyTheme();
          heading.invalidate();
          input.invalidate();
          hint.invalidate();
        },
        handleInput: dispatchInput,
        handleMouse(event: TuiMouseEvent) {
          if (!retainOwnership()) return { handled: true };
          if (event.width !== renderedWidth || event.y !== inputRow) return undefined;
          return input.handleMouse({ ...event, y: 0, width: renderedWidth, height: 1 });
        },
        dispose() {
          inputRow = -1;
          renderedWidth = 0;
          input.clear();
        },
      } satisfies Focusable & {
        render(width: number): string[];
        invalidate(): void;
        handleInput(data: string): void;
        handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined;
        dispose(): void;
      };
    },
  });
  return result.kind === "completed" ? result.value : result;
}

class MaskedInput implements Focusable {
  focused = false;
  private value: string[] = [];
  private cursor = 0;
  private paste = "";
  private pasting = false;
  private renderedStart = 0;
  private renderedCount = 0;
  private lastAction: "kill" | "type-word" | { yankStart: number } | null = null;
  private killRing: string[] = [];
  private undoStack: Array<{ value: string[]; cursor: number }> = [];

  constructor(private readonly keybindings: KeybindingsManager) {}

  get isPasting() {
    return this.pasting;
  }

  getValue() {
    return this.value.join("");
  }

  handleInput(data: string) {
    if (data.includes("\u001b[200~")) {
      this.pasting = true;
      this.paste = "";
      data = data.replace("\u001b[200~", "");
    }
    if (this.pasting) {
      this.paste += data;
      const end = this.paste.indexOf("\u001b[201~");
      if (end < 0) return;
      const pasted = this.paste
        .slice(0, end)
        .replace(/[\r\n]/gu, "")
        .replace(/\t/gu, "    ");
      this.lastAction = null;
      this.pushUndo();
      this.insert(pasted);
      const remaining = this.paste.slice(end + 6);
      this.paste = "";
      this.pasting = false;
      return remaining || undefined;
    }
    if (this.keybindings.matches(data, "tui.editor.undo")) {
      this.undo();
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.deleteCharBackward")) {
      this.lastAction = null;
      if (this.cursor > 0) {
        this.pushUndo();
        this.remove(this.cursor - 1, this.cursor);
      }
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.deleteCharForward")) {
      this.lastAction = null;
      if (this.cursor < this.value.length) {
        this.pushUndo();
        this.remove(this.cursor, this.cursor + 1);
      }
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.deleteWordBackward")) {
      this.deleteWordBackward();
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.deleteWordForward")) {
      this.deleteWordForward();
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.deleteToLineStart")) {
      this.deleteToLineStart();
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.deleteToLineEnd")) {
      this.deleteToLineEnd();
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.yank")) {
      this.yank();
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.yankPop")) {
      this.yankPop();
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.cursorLeft")) {
      this.lastAction = null;
      this.cursor = Math.max(0, this.cursor - 1);
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.cursorRight")) {
      this.lastAction = null;
      this.cursor = Math.min(this.value.length, this.cursor + 1);
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.cursorLineStart")) {
      this.lastAction = null;
      this.cursor = 0;
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.cursorLineEnd")) {
      this.lastAction = null;
      this.cursor = this.value.length;
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.cursorWordLeft")) {
      this.moveWordBackward();
      return;
    }
    if (this.keybindings.matches(data, "tui.editor.cursorWordRight")) {
      this.moveWordForward();
      return;
    }
    const printable = decodePrintableKey(data) ?? data;
    if (!hasControlCharacter(printable) && printable.length > 0) {
      if (isSecretWhitespace(printable) || this.lastAction !== "type-word") this.pushUndo();
      this.lastAction = "type-word";
      this.insert(printable);
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "press" || event.button !== "left") return undefined;
    const target = this.renderedStart + Math.max(0, Math.min(this.renderedCount, event.x - 2));
    this.cursor = Math.max(0, Math.min(this.value.length, target));
    this.lastAction = null;
    return { handled: true, focus: true };
  }

  render(width: number) {
    const prompt = "> ";
    const available = width - prompt.length;
    if (available <= 0) {
      this.renderedStart = 0;
      this.renderedCount = 0;
      return [truncateToWidth(prompt, Math.max(0, width))];
    }
    const contentWidth = Math.max(0, available - 1);
    let start = 0;
    if (this.value.length > contentWidth) {
      start = Math.max(0, Math.min(this.cursor - Math.floor(contentWidth / 2), this.value.length - contentWidth));
    }
    const end = Math.min(this.value.length, start + contentWidth);
    const visibleCursor = Math.max(0, Math.min(this.cursor - start, end - start));
    const masks = Array.from({ length: end - start }, () => "•");
    const before = masks.slice(0, visibleCursor).join("");
    const atCursor = visibleCursor < masks.length ? "•" : " ";
    const after = masks.slice(visibleCursor + (visibleCursor < masks.length ? 1 : 0)).join("");
    const marker = this.focused ? CURSOR_MARKER : "";
    this.renderedStart = start;
    this.renderedCount = end - start;
    return [truncateToWidth(`${prompt}${before}${marker}${renderFakeCursor(atCursor)}${after}`, width, "")];
  }

  invalidate() {}

  clear() {
    this.value.fill("");
    for (const snapshot of this.undoStack) snapshot.value.fill("");
    this.killRing.fill("");
    this.value = [];
    this.killRing = [];
    this.undoStack = [];
    this.paste = "";
    this.cursor = 0;
    this.pasting = false;
    this.renderedStart = 0;
    this.renderedCount = 0;
    this.lastAction = null;
  }

  private replaceText(start: number, end: number, text: string) {
    const value = this.getValue();
    this.value = secretGraphemes(value.slice(0, start) + text + value.slice(end));
    this.cursor = graphemeIndexAtCodeUnit(this.value, start + text.length);
    return value.slice(start, end);
  }

  private insert(value: string) {
    const start = this.codeUnitsAt(this.cursor);
    this.replaceText(start, start, value);
  }

  private remove(start: number, end: number) {
    return this.replaceText(this.codeUnitsAt(start), this.codeUnitsAt(end), "");
  }

  private deleteWordBackward() {
    if (this.cursor === 0) return;
    const wasKill = this.lastAction === "kill";
    this.pushUndo();
    const end = this.cursor;
    this.moveWordBackward();
    const deleted = this.remove(this.cursor, end);
    this.pushKill(deleted, true, wasKill);
    this.lastAction = "kill";
  }

  private deleteWordForward() {
    if (this.cursor >= this.value.length) return;
    const wasKill = this.lastAction === "kill";
    this.pushUndo();
    const start = this.cursor;
    this.moveWordForward();
    const deleted = this.remove(start, this.cursor);
    this.pushKill(deleted, false, wasKill);
    this.lastAction = "kill";
  }

  private deleteToLineStart() {
    if (this.cursor === 0) return;
    const wasKill = this.lastAction === "kill";
    this.pushUndo();
    const deleted = this.remove(0, this.cursor);
    this.pushKill(deleted, true, wasKill);
    this.lastAction = "kill";
  }

  private deleteToLineEnd() {
    if (this.cursor >= this.value.length) return;
    const wasKill = this.lastAction === "kill";
    this.pushUndo();
    const deleted = this.remove(this.cursor, this.value.length);
    this.pushKill(deleted, false, wasKill);
    this.lastAction = "kill";
  }

  private yank() {
    const text = this.killRing.at(-1);
    if (!text) return;
    this.pushUndo();
    const yankStart = this.codeUnitsAt(this.cursor);
    this.replaceText(yankStart, yankStart, text);
    this.lastAction = { yankStart };
  }

  private yankPop() {
    if (!this.lastAction || typeof this.lastAction !== "object" || this.killRing.length <= 1) return;
    const { yankStart } = this.lastAction;
    const latest = this.killRing.pop();
    if (latest === undefined) return;
    this.pushUndo();
    this.killRing.unshift(latest);
    this.replaceText(yankStart, yankStart + latest.length, this.killRing.at(-1) ?? "");
  }

  private pushKill(text: string, prepend: boolean, accumulate: boolean) {
    if (!text) return;
    const latest = this.killRing.length - 1;
    if (accumulate && latest >= 0) {
      const previous = this.killRing[latest] ?? "";
      this.killRing[latest] = prepend ? text + previous : previous + text;
    } else this.killRing.push(text);
  }

  private moveWordBackward() {
    if (this.cursor === 0) return;
    this.lastAction = null;
    const target = findSecretWordBackward(this.getValue(), this.codeUnitsAt(this.cursor));
    this.cursor = graphemeIndexAtCodeUnit(this.value, target);
  }

  private moveWordForward() {
    if (this.cursor >= this.value.length) return;
    this.lastAction = null;
    const target = findSecretWordForward(this.getValue(), this.codeUnitsAt(this.cursor));
    this.cursor = graphemeIndexAtCodeUnit(this.value, target);
  }

  private pushUndo() {
    this.undoStack.push({ value: [...this.value], cursor: this.cursor });
  }

  private undo() {
    const snapshot = this.undoStack.pop();
    if (!snapshot) return;
    this.value.fill("");
    this.value = snapshot.value;
    this.cursor = snapshot.cursor;
    this.lastAction = null;
  }

  private codeUnitsAt(index: number) {
    return this.value.slice(0, index).join("").length;
  }
}

const secretGraphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const secretGraphemes = (value: string) => Array.from(secretGraphemeSegmenter.segment(value), ({ segment }) => segment);
const secretWordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const SECRET_WORD_PUNCTUATION = new Set("(){}[]<>.,;:'\"!?+-=*/\\|&%^$#@~`");

function findSecretWordBackward(value: string, cursor: number) {
  if (cursor <= 0) return 0;
  const segments = [...secretWordSegmenter.segment(value.slice(0, cursor))];
  let target = cursor;
  while (segments.length > 0 && isSecretWhitespace(segments.at(-1)?.segment ?? "")) {
    target -= segments.pop()?.segment.length ?? 0;
  }
  const last = segments.at(-1);
  if (!last) return target;
  if (last.isWordLike) {
    const punctuationEnd = lastSecretPunctuationEnd(last.segment);
    target -= punctuationEnd === undefined ? last.segment.length : last.segment.length - punctuationEnd;
    return target;
  }
  while (segments.length > 0) {
    const segment = segments.at(-1);
    if (!segment || segment.isWordLike || isSecretWhitespace(segment.segment)) break;
    target -= segments.pop()?.segment.length ?? 0;
  }
  return target;
}

function findSecretWordForward(value: string, cursor: number) {
  if (cursor >= value.length) return value.length;
  const segments = [...secretWordSegmenter.segment(value.slice(cursor))];
  let target = cursor;
  while (segments.length > 0 && isSecretWhitespace(segments[0]?.segment ?? "")) {
    target += segments.shift()?.segment.length ?? 0;
  }
  const first = segments[0];
  if (!first) return target;
  if (first.isWordLike) {
    target += firstSecretPunctuationIndex(first.segment) ?? first.segment.length;
    return target;
  }
  while (segments.length > 0) {
    const segment = segments[0];
    if (!segment || segment.isWordLike || isSecretWhitespace(segment.segment)) break;
    target += segments.shift()?.segment.length ?? 0;
  }
  return target;
}

function graphemeIndexAtCodeUnit(graphemes: readonly string[], target: number) {
  let codeUnits = 0;
  for (const [index, grapheme] of graphemes.entries()) {
    if (codeUnits >= target) return index;
    codeUnits += grapheme.length;
  }
  return graphemes.length;
}

function isSecretWhitespace(value: string) {
  return /\s/u.test(value);
}

function firstSecretPunctuationIndex(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    if (SECRET_WORD_PUNCTUATION.has(value[index] ?? "")) return index;
  }
  return undefined;
}

function lastSecretPunctuationEnd(value: string) {
  for (let index = value.length - 1; index >= 0; index -= 1) {
    if (SECRET_WORD_PUNCTUATION.has(value[index] ?? "")) return index + 1;
  }
  return undefined;
}

function hasControlCharacter(value: string) {
  return [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  });
}
