import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  CURSOR_MARKER,
  Editor,
  type Focusable,
  isKeyRelease,
  matchesKey,
  renderFakeCursor,
  Text,
  type TuiMouseEvent,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { CustomInteractionComponent, CustomInteractionContext } from "../custom-interaction.js";
import type { RunEditorOptions } from "../editor.js";
import { editInExternalEditor } from "../external-editor.js";
import { createPasteGuard } from "../input-guard.js";
import { sanitizeTerminalText } from "../terminal-text.js";
import type { MenuCloseReason } from "../types.js";

export type EditorOutcome = { kind: "submitted"; value: string } | { kind: "closed"; reason: MenuCloseReason };
type Host = CustomInteractionContext<EditorOutcome, ExtensionContext>;
const graphemes = new Intl.Segmenter();
const [cursorStart, cursorEnd] = renderFakeCursor("CELL").split("CELL");

function safeEditorRows(editor: Editor, width: number): string[] {
  const focused = editor.focused;
  let plain: string[];
  let marked: string[];
  try {
    editor.focused = false;
    plain = editor.render(width);
    editor.focused = true;
    marked = editor.render(width);
  } finally {
    editor.focused = focused;
  }
  return marked.map((line, row) => {
    if (row === 0 || row === marked.length - 1) return line;
    const marker = CURSOR_MARKER + cursorStart;
    for (let i = line.indexOf(marker); i >= 0; i = line.indexOf(marker, i + 1)) {
      const before = line.slice(0, i);
      if (before + line.slice(i + CURSOR_MARKER.length) !== plain[row]) continue;
      const end = line.indexOf(cursorEnd, i + marker.length);
      if (end < 0) break;
      const cell = sanitizeTerminalText(line.slice(i + marker.length, end));
      return (
        sanitizeTerminalText(before) +
        (focused ? CURSOR_MARKER : "") +
        renderFakeCursor(cell) +
        sanitizeTerminalText(line.slice(end + cursorEnd.length))
      );
    }
    return sanitizeTerminalText(line);
  });
}

function hints({ keybindings, theme }: Host): string {
  const actions = [
    ["tui.input.submit", "submit"],
    ["tui.input.newLine", "newline"],
    ["tui.select.cancel", "cancel"],
    ["app.editor.external", "external editor"],
  ] as const;
  return actions
    .map(([action, label]) => {
      const keys = sanitizeTerminalText(keybindings.getKeys(action).join("/"));
      const display = process.platform === "darwin" ? keys.replace(/\balt\b/gi, "option") : keys;
      return theme.fg("dim", display) + theme.fg("muted", ` ${label}`);
    })
    .join("  ");
}

export class EditorDialog implements CustomInteractionComponent, Focusable {
  private readonly editor: Editor;
  private readonly heading = new Text("", 1, 0);
  private readonly hint = new Text("", 1, 0);
  private readonly status = new Text("", 1, 0);
  private readonly paste = createPasteGuard();
  private pending?: Promise<void>;
  private geometry?: { top: number; height: number; width: number; cursorRow: number; offset: number };
  private minimumWidth = 3;
  private layoutWidth = 0;
  private unsafe = false;
  private failed = false;

  constructor(
    private readonly host: Host,
    private readonly options: RunEditorOptions,
    private readonly canRestoreParent: () => boolean,
  ) {
    const { tui, theme, complete } = host;
    const accent = (text: string) => theme.fg("accent", text);
    const muted = (text: string) => theme.fg("muted", text);
    this.editor = new Editor(tui, {
      borderColor: (text) => theme.fg("borderMuted", text),
      selectList: {
        selectedPrefix: accent,
        selectedText: accent,
        description: muted,
        scrollInfo: muted,
        noMatch: muted,
      },
    });
    this.editor.onSubmit = (value) => complete({ kind: "submitted", value });
    this.editor.onChange = (text) => {
      this.unsafe = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(text.replaceAll("\n", ""));
      this.minimumWidth = 3;
      if (/\P{ASCII}/u.test(text)) {
        for (const { segment } of graphemes.segment(text))
          this.minimumWidth = Math.max(this.minimumWidth, visibleWidth(segment) + 1);
      }
    };
    if (options.prefill) this.editor.setText(options.prefill);
  }

  get capturesViewportInput() {
    return this.editor.capturesViewportInput;
  }

  get focused() {
    return this.editor.focused;
  }
  set focused(value: boolean) {
    this.editor.focused = value;
  }

  render(available: number): string[] {
    this.geometry = undefined;
    if (!Number.isFinite(available) || available < 1) return [];
    const width = Math.floor(available);
    const { theme, tui } = this.host;
    const border = theme.fg("border", "─".repeat(width));
    this.heading.setText(theme.fg("accent", this.options.title));
    this.hint.setText(hints(this.host));
    this.status.setText(this.failed ? theme.fg("warning", "External editor failed; prompt unchanged") : "");
    const header = [border, "", ...this.heading.render(width), ""];
    this.layoutWidth = Math.max(width, this.minimumWidth);
    const body = this.unsafe ? safeEditorRows(this.editor, this.layoutWidth) : this.editor.render(this.layoutWidth);
    const cursorPrefix = (this.focused ? CURSOR_MARKER : "") + cursorStart;
    const cursorRow = body.findIndex((line) => line.includes(cursorPrefix));
    let offset = 0;
    if (this.layoutWidth > width && cursorRow >= 0) {
      const row = body[cursorRow];
      const marker = row.indexOf(cursorPrefix);
      const end = row.indexOf(cursorEnd, marker + cursorPrefix.length) + cursorEnd.length;
      const throughCursor = row.slice(0, end);
      const columns = visibleWidth(throughCursor);
      if (columns === width) body[cursorRow] = throughCursor;
      if (columns > width) {
        offset = visibleWidth(row.slice(0, marker));
        body[cursorRow] = columns - offset > width ? `${cursorPrefix} ${cursorEnd}` : throughCursor.slice(marker);
      }
    }
    const lines = [...header, ...body, ...this.status.render(width), "", ...this.hint.render(width), "", border];
    const budget = Math.max(1, tui.terminal.rows - 3);
    const cursor = header.length + Math.max(1, cursorRow);
    const start = Math.max(0, Math.min(lines.length - budget, cursor - Math.floor(budget / 2)));
    this.geometry = { top: header.length - start, height: body.length, width, cursorRow, offset };
    return lines.slice(start, start + budget).map((line) => truncateToWidth(line, width, ""));
  }

  invalidate() {
    this.geometry = undefined;
    this.editor.invalidate();
    this.heading.invalidate();
    this.hint.invalidate();
    this.status.invalidate();
  }

  handleMouse(event: TuiMouseEvent) {
    const frame = this.geometry;
    if (
      !frame ||
      this.pending ||
      this.host.signal.aborted ||
      event.x < 0 ||
      event.x >= frame.width ||
      event.y < 0 ||
      event.y >= event.height
    )
      return;
    const y = event.y - frame.top;
    if (y < 0 || y >= frame.height) return;
    const x = event.x + (y === frame.cursorRow ? frame.offset : 0);
    const handled = this.editor.handleMouse({ ...event, x, y, height: frame.height, width: this.layoutWidth });
    if (handled) this.host.tui.requestRender();
    return handled;
  }

  handleInput(data: string) {
    const { keybindings, signal, complete, tui } = this.host;
    if (this.pending || signal.aborted || isKeyRelease(data)) return;
    this.geometry = undefined;
    if (this.options.isCurrent?.() === false) return complete({ kind: "closed", reason: "close" });
    if (this.paste(data) !== "paste") {
      if (matchesKey(data, "ctrl+c")) return complete({ kind: "closed", reason: "close" });
      if (keybindings.matches(data, "tui.select.cancel")) return complete({ kind: "closed", reason: "back" });
      if (keybindings.matches(data, "app.editor.external")) {
        const { handoff } = this.options;
        if (handoff?.pending) return;
        this.pending = this.editExternally().finally(() => {
          if (handoff) handoff.pending = undefined;
          this.pending = undefined;
        });
        if (handoff) handoff.pending = this.pending;
        return;
      }
    }
    if (this.layoutWidth < this.minimumWidth) {
      this.layoutWidth = Math.max(this.minimumWidth, tui.terminal.columns);
      this.editor.render(this.layoutWidth);
    }
    this.editor.handleInput(data);
    if (!signal.aborted) tui.requestRender();
  }

  private async editExternally() {
    const { tui, signal, complete } = this.host;
    const draft = this.editor.getExpandedText();
    let stopped = false;
    try {
      tui.stop();
      stopped = true;
      const value = await editInExternalEditor(draft, this.options.externalEditorCommand, signal);
      if (!signal.aborted && this.options.isCurrent?.() !== false && value !== draft) this.editor.setText(value);
      this.failed = false;
    } catch {
      this.failed = true;
    } finally {
      if (!signal.aborted && this.options.isCurrent?.() === false) complete({ kind: "closed", reason: "close" });
      if (this.canRestoreParent()) {
        if (stopped) tui.start();
        tui.requestRender(true);
      }
    }
  }

  async waitForPending() {
    await this.pending;
  }

  dispose() {
    this.geometry = undefined;
    this.editor.focused = false;
    this.editor.onChange = undefined;
    this.editor.onSubmit = undefined;
  }
}
