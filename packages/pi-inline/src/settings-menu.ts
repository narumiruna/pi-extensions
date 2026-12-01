import { stripVTControlCharacters } from "node:util";
import { type ExtensionCommandContext, getSettingsListTheme } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, matchesKey, type SettingItem, SettingsList, type TuiMouseEvent } from "@earendil-works/pi-tui";
import {
  HorizontalRule,
  renderBoundedFrameLayout,
  runCustomInteraction,
  sanitizeTerminalDocument,
} from "@narumitw/pi-tui-kit";
import { createPromptHintEditor } from "./prompt-hint-editor.js";
import {
  CODE_BLOCK_COPY_BUTTON_POSITIONS,
  CODE_BLOCK_COPY_MODES,
  COPY_BUTTON_STYLES,
  type CodeBlockCopyButtonPosition,
  type CodeBlockCopyMode,
  type CopyButtonStyle,
  type PromptHintChange,
  type PromptHintSettings,
} from "./settings.js";

interface InlineSettingsOptions {
  signal: AbortSignal;
  wikilinks: boolean;
  setWikilinks(enabled: boolean): void;
  saved: PromptHintSettings;
  active: PromptHintSettings;
  saveBlocked: boolean;
  codeBlockCopyMode: CodeBlockCopyMode;
  codeBlockCopyButtonPosition: CodeBlockCopyButtonPosition;
  copyButtonStyle: CopyButtonStyle;
  saveCodeBlockCopyMode(mode: CodeBlockCopyMode, signal: AbortSignal): Promise<boolean>;
  saveCodeBlockCopyButtonPosition(position: CodeBlockCopyButtonPosition, signal: AbortSignal): Promise<boolean>;
  saveCopyButtonStyle(style: CopyButtonStyle, signal: AbortSignal): Promise<boolean>;
  save(change: PromptHintChange, signal: AbortSignal): Promise<boolean>;
}

const VALUES = ["On", "Off"];
const COPY_LABELS: Record<CodeBlockCopyMode, string> = { click: "Click block", button: "Copy button", off: "Off" };
const POSITION_LABELS: Record<CodeBlockCopyButtonPosition, string> = { left: "Left", right: "Right" };
const STYLE_LABELS: Record<CopyButtonStyle, string> = { icon: "Icon", text: "Text" };

function onOff(enabled: boolean) {
  return enabled ? "On" : "Off";
}

export async function showInlineSettings(
  ctx: ExtensionCommandContext,
  options: InlineSettingsOptions,
): Promise<boolean | "saved-after-cancel"> {
  let savedWhileClosing = false;
  const result = await runCustomInteraction<boolean>(ctx, {
    blocked: { kind: "question", message: "Edit Inline settings" },
    signal: options.signal,
    create({ tui, theme, keybindings, signal, complete }) {
      const rule = new HorizontalRule({ ruleStyle: (text) => theme.fg("border", text) });
      const cursor = stripVTControlCharacters(getSettingsListTheme().cursor);
      const reloadPending =
        options.saved.enabled !== options.active.enabled || options.saved.text !== options.active.text;
      const promptValue = `${onOff(options.saved.enabled)}${reloadPending ? " (reload pending)" : ""}`;
      let pending: Promise<void> | undefined;
      let saving: string | undefined;
      let copyMode = options.codeBlockCopyMode;
      let buttonPosition = options.codeBlockCopyButtonPosition;
      let buttonStyle = options.copyButtonStyle;
      let editor: ReturnType<typeof createPromptHintEditor> | undefined;
      let focused = false;
      let renderedWidth = 0;
      let contentHeight = 0;
      let mousePressed = false;
      const mouseRows = new Map<number, number>();

      function save(change: () => PromptHintChange, unchanged?: () => void) {
        if (signal.aborted || pending || options.saveBlocked) return;
        saving = "Saving prompt hint…";
        pending = Promise.resolve().then(async () => {
          try {
            if (signal.aborted) return;
            const changed = await options.save(change(), signal);
            if (signal.aborted) {
              savedWhileClosing = changed;
              return;
            }
            if (changed) complete(true);
            else unchanged?.();
          } catch (error) {
            if (signal.aborted) return;
            const detail = error instanceof Error ? sanitizeTerminalDocument(error.message).replace(/\n/gu, " ") : "";
            ctx.ui.notify(detail || "Could not save the prompt hint.", "error");
          } finally {
            pending = undefined;
            saving = undefined;
            if (!signal.aborted) tui.requestRender();
          }
        });
      }

      function saveCopySetting(save: () => Promise<boolean>, apply: () => void) {
        if (signal.aborted || pending || options.saveBlocked) return;
        saving = "Saving copy settings…";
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
            saving = undefined;
            if (!signal.aborted) tui.requestRender();
          }
        });
      }

      const items: SettingItem[] = [
        {
          id: "wikilinks",
          label: "Wikilinks",
          currentValue: onOff(options.wikilinks),
          values: VALUES,
          description: "Resolve Wikilinks in this session.",
        },
        {
          id: "promptHintEnabled",
          label: "Prompt Hint",
          currentValue: promptValue,
          values: options.saveBlocked ? undefined : [promptValue, onOff(!options.saved.enabled)],
          description: reloadPending
            ? `The active hint is ${onOff(options.active.enabled)}. Reload to apply saved settings.`
            : "Include the saved prompt hint in new sessions.",
        },
        {
          id: "promptHintText",
          label: "Edit Prompt Hint…",
          currentValue: "",
          description: "Edit the saved text, even when Prompt Hint is Off.",
          submenu: options.saveBlocked
            ? undefined
            : (_value, finish) => {
                const back = () => {
                  if (editor) editor.focused = false;
                  editor = undefined;
                  mousePressed = false;
                  mouseRows.clear();
                  finish();
                };
                editor = createPromptHintEditor(tui, theme, keybindings, options.saved.text, {
                  back,
                  cancel: () => complete(false),
                  save: (draft) => save(() => ({ key: "promptHintText", value: draft() }), back),
                });
                editor.focused = focused;
                mouseRows.clear();
                return editor;
              },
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
        {
          id: "copyButtonStyle",
          label: "Copy Button Style",
          currentValue: STYLE_LABELS[buttonStyle],
          values: options.saveBlocked ? undefined : COPY_BUTTON_STYLES.map((style) => STYLE_LABELS[style]),
          description: "Show an icon or text on file path and code block copy buttons.",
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
          if (id === "promptHintEnabled") {
            // Native SettingsList cycles first; keep the displayed value until a save succeeds.
            list.updateValue(id, promptValue);
            save(() => ({ key: id, value: value === "On" }));
          }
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
          if (id === "copyButtonStyle") {
            list.updateValue(id, STYLE_LABELS[buttonStyle]);
            const style = COPY_BUTTON_STYLES.find((style) => STYLE_LABELS[style] === value);
            if (style)
              saveCopySetting(
                () => options.saveCopyButtonStyle(style, signal),
                () => {
                  buttonStyle = style;
                  list.updateValue(id, STYLE_LABELS[style]);
                },
              );
          }
        },
        () => complete(false),
      );

      return {
        capturesViewportInput: true,
        get focused() {
          return focused;
        },
        set focused(value: boolean) {
          focused = value;
          if (editor) editor.focused = value;
        },
        render(width: number) {
          renderedWidth = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
          // The native list needs four cells for its row prefix and description layout.
          // Drop its fixed Enter/Space/Esc hint; it does not reflect remapped bindings.
          const content = editor ? editor.render(renderedWidth) : list.render(Math.max(4, renderedWidth)).slice(0, -2);
          contentHeight = content.length;
          const focusedRow = content.findIndex((line) =>
            editor ? line.includes(CURSOR_MARKER) : stripVTControlCharacters(line).startsWith(cursor),
          );
          const terminalRows = Number.isFinite(tui.terminal.rows) ? Math.floor(tui.terminal.rows) : 24;
          const status = saving ?? (options.saveBlocked ? "Repair pi-inline.json before saving settings." : undefined);
          const frame = renderBoundedFrameLayout({
            width: renderedWidth,
            maxRows: Math.max(1, terminalRows - 3),
            rule: rule.render(renderedWidth)[0] ?? "",
            title: [theme.fg("accent", theme.bold(editor ? "Edit Prompt Hint" : "Inline Settings"))],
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
          if (matchesKey(data, "ctrl+c") && !editor?.pasting) complete(false);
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
          if (!editor && event.type === "click" && event.button === "left" && !mousePressed) {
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
          if (editor) editor.focused = false;
          mouseRows.clear();
        },
        waitForPending: () => pending ?? Promise.resolve(),
      };
    },
  });
  if (result.kind !== "completed") return false;
  return savedWhileClosing ? "saved-after-cancel" : result.value;
}
