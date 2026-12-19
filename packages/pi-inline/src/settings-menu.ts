import { stripVTControlCharacters } from "node:util";
import { type ExtensionCommandContext, getSettingsListTheme } from "@earendil-works/pi-coding-agent";
import { matchesKey, type SettingItem, SettingsList, type TuiMouseEvent } from "@earendil-works/pi-tui";
import {
  HorizontalRule,
  renderBoundedFrameLayout,
  runCustomInteraction,
  sanitizeTerminalDocument,
} from "@narumitw/pi-tui-kit";
import {
  CODE_BLOCK_COPY_BUTTON_POSITIONS,
  CODE_BLOCK_COPY_MODES,
  type CodeBlockCopyButtonPosition,
  type CodeBlockCopyMode,
} from "./settings.js";

interface InlineSettingsOptions {
  signal: AbortSignal;
  wikilinks: boolean;
  setWikilinks(enabled: boolean): void;
  saveBlocked: boolean;
  codeBlockCopyMode: CodeBlockCopyMode;
  codeBlockCopyButtonPosition: CodeBlockCopyButtonPosition;
  saveCodeBlockCopyMode(mode: CodeBlockCopyMode, signal: AbortSignal): Promise<boolean>;
  saveCodeBlockCopyButtonPosition(position: CodeBlockCopyButtonPosition, signal: AbortSignal): Promise<boolean>;
}

const COPY_LABELS: Record<CodeBlockCopyMode, string> = { click: "Click block", button: "Copy button", off: "Off" };
const POSITION_LABELS: Record<CodeBlockCopyButtonPosition, string> = { left: "Left", right: "Right" };

export async function showInlineSettings(ctx: ExtensionCommandContext, options: InlineSettingsOptions): Promise<void> {
  await runCustomInteraction<void>(ctx, {
    blocked: { kind: "question", message: "Edit Inline settings" },
    signal: options.signal,
    create({ tui, theme, signal, complete }) {
      const rule = new HorizontalRule({ ruleStyle: (text) => theme.fg("border", text) });
      const cursor = stripVTControlCharacters(getSettingsListTheme().cursor);
      let pending: Promise<void> | undefined;
      let copyMode = options.codeBlockCopyMode;
      let buttonPosition = options.codeBlockCopyButtonPosition;
      let renderedWidth = 0;
      let contentHeight = 0;
      let mousePressed = false;
      const mouseRows = new Map<number, number>();

      function saveCopySetting(save: () => Promise<boolean>, apply: () => void) {
        if (signal.aborted || pending || options.saveBlocked) return;
        pending = Promise.resolve().then(async () => {
          try {
            if (signal.aborted || !(await save()) || signal.aborted) return;
            apply();
          } catch (error) {
            if (signal.aborted) return;
            const detail = error instanceof Error ? sanitizeTerminalDocument(error.message).replace(/\n/gu, " ") : "";
            ctx.ui.notify(detail || "Could not save the copy setting.", "error");
          } finally {
            pending = undefined;
            if (!signal.aborted) tui.requestRender();
          }
        });
      }

      const items: SettingItem[] = [
        {
          id: "wikilinks",
          label: "Wikilinks",
          currentValue: options.wikilinks ? "On" : "Off",
          values: ["On", "Off"],
          description: "Resolve Wikilinks in this session.",
        },
        {
          id: "codeBlockCopyMode",
          label: "Code Block Copy",
          currentValue: COPY_LABELS[copyMode],
          values: options.saveBlocked ? undefined : CODE_BLOCK_COPY_MODES.map((mode) => COPY_LABELS[mode]),
          description: "Choose how to copy a whole code block in fullscreen.",
        },
        {
          id: "codeBlockCopyButtonPosition",
          label: "Copy Button Position",
          currentValue: POSITION_LABELS[buttonPosition],
          values: options.saveBlocked
            ? undefined
            : CODE_BLOCK_COPY_BUTTON_POSITIONS.map((position) => POSITION_LABELS[position]),
          description: "Align the button below code blocks.",
        },
      ];
      const list = new SettingsList(
        items,
        items.length,
        {
          label: (text, selected) => (selected ? theme.fg("accent", text) : text),
          value: (text, selected) => theme.fg(selected ? "accent" : "muted", text),
          description: (text) => theme.fg("muted", text),
          cursor: theme.fg("accent", cursor),
          hint: (text) => theme.fg("muted", text),
        },
        (id, value) => {
          if (signal.aborted) return;
          if (id === "wikilinks") options.setWikilinks(value === "On");
          if (id === "codeBlockCopyMode") {
            list.updateValue(id, COPY_LABELS[copyMode]);
            const mode = CODE_BLOCK_COPY_MODES.find((mode) => COPY_LABELS[mode] === value);
            if (mode)
              saveCopySetting(
                () => options.saveCodeBlockCopyMode(mode, signal),
                () => {
                  copyMode = mode;
                  list.updateValue(id, COPY_LABELS[mode]);
                },
              );
          }
          if (id === "codeBlockCopyButtonPosition") {
            list.updateValue(id, POSITION_LABELS[buttonPosition]);
            const position = CODE_BLOCK_COPY_BUTTON_POSITIONS.find((position) => POSITION_LABELS[position] === value);
            if (position)
              saveCopySetting(
                () => options.saveCodeBlockCopyButtonPosition(position, signal),
                () => {
                  buttonPosition = position;
                  list.updateValue(id, POSITION_LABELS[position]);
                },
              );
          }
        },
        complete,
      );

      return {
        capturesViewportInput: true,
        render(width: number) {
          renderedWidth = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
          // The native list needs four cells for its row prefix and description layout.
          // Drop its fixed Enter/Space/Esc hint; it does not reflect remapped bindings.
          const content = list.render(Math.max(4, renderedWidth)).slice(0, -2);
          contentHeight = content.length;
          const focusedRow = content.findIndex((line) => stripVTControlCharacters(line).startsWith(cursor));
          const terminalRows = Number.isFinite(tui.terminal.rows) ? Math.floor(tui.terminal.rows) : 24;
          const status = pending
            ? "Saving copy settings…"
            : options.saveBlocked
              ? "Repair pi-inline.json before saving settings."
              : undefined;
          const frame = renderBoundedFrameLayout({
            width: renderedWidth,
            maxRows: Math.max(1, terminalRows - 3),
            rule: rule.render(renderedWidth)[0] ?? "",
            title: [theme.fg("accent", theme.bold("Inline Settings"))],
            context: status ? [theme.fg("muted", status)] : [],
            content,
            priorityRows: focusedRow < 0 ? [] : [focusedRow],
            focusedRow,
          });
          mouseRows.clear();
          for (const { frameIndex, contentIndex } of frame.contentRows) mouseRows.set(frameIndex, contentIndex);
          return frame.lines;
        },
        invalidate() {
          list.invalidate();
          rule.invalidate();
          mouseRows.clear();
          mousePressed = false;
        },
        handleInput(data: string) {
          if (signal.aborted) return;
          mousePressed = false;
          mouseRows.clear();
          if (matchesKey(data, "ctrl+c")) complete();
          else if (!pending) list.handleInput(data);
          if (!signal.aborted) tui.requestRender();
        },
        handleMouse(event: TuiMouseEvent) {
          if (signal.aborted || pending) return;
          const nativeRow = mouseRows.get(event.y);
          if (nativeRow === undefined || event.x < 0 || event.x >= renderedWidth) {
            mousePressed = false;
            return;
          }
          const nativeEvent = { ...event, y: nativeRow, width: renderedWidth, height: contentHeight };
          if (event.type === "click" && event.button === "left" && !mousePressed) {
            // Clear a stale native press when a previous gesture ended outside the list.
            list.handleMouse({ ...nativeEvent, type: "press" });
          }
          const result = list.handleMouse(nativeEvent);
          if (event.type === "press" && event.button === "left") mousePressed = result?.handled === true;
          if (event.type === "click" || event.type === "wheel") mousePressed = false;
          if (result?.handled && result.render !== false && !signal.aborted) tui.requestRender();
          return result;
        },
        dispose() {
          mouseRows.clear();
        },
        waitForPending: () => pending ?? Promise.resolve(),
      };
    },
  });
}
