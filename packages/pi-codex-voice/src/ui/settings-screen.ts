import { stripVTControlCharacters } from "node:util";
import { getSupportedThinkingLevels, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  type ExtensionCommandContext,
  getSelectListTheme,
  getSettingsListTheme,
} from "@earendil-works/pi-coding-agent";
import {
  CURSOR_MARKER,
  Editor,
  type Focusable,
  isKeyRelease,
  matchesKey,
  type SettingItem,
  SettingsList,
} from "@earendil-works/pi-tui";
import {
  type CustomInteractionComponent,
  type CustomInteractionContext,
  createFramedSettingsMouseRouter,
  formatInteractionHints,
  HorizontalRule,
  renderBoundedFrameLayout,
  runCustomInteraction,
  runModelSelector,
  sanitizeTerminalText,
} from "@narumitw/pi-tui-kit";
import { availableModels, modelRef } from "../post-processing/pi-model.js";
import type { VoiceSettings } from "../settings.js";

type Field = keyof VoiceSettings;
type Change = { id: Field; value: string };

function framed<T>(
  { tui, theme, keybindings, signal, complete }: CustomInteractionContext<T | undefined>,
  control: SettingsList | Editor,
): CustomInteractionComponent & Focusable {
  const editor = control instanceof Editor ? control : undefined;
  const rule = new HorizontalRule({ ruleStyle: (text) => theme.fg("border", text) });
  const mouse = createFramedSettingsMouseRouter((event) => control.handleMouse(event));
  const help = editor
    ? `${keybindings.getKeys("tui.input.submit").join("/")} to save · ${keybindings.getKeys("tui.input.newLine").join("/")} for a new line · ${keybindings.getKeys("tui.select.cancel").join("/")} to cancel`
    : "Changes save immediately and apply to the next recording.";
  return {
    get capturesViewportInput() {
      return control.capturesViewportInput;
    },
    get focused() {
      return editor?.focused ?? false;
    },
    set focused(value) {
      if (editor) editor.focused = value;
    },
    render(width) {
      const content = control.render(Math.max(3, width));
      const focusedRow = Math.max(
        0,
        content.findIndex((line) =>
          editor ? line.includes(CURSOR_MARKER) : stripVTControlCharacters(line).startsWith("→"),
        ),
      );
      const frame = renderBoundedFrameLayout({
        width,
        maxRows: Math.max(1, tui.terminal.rows - 3),
        rule: rule.render(width)[0] ?? "",
        title: [theme.fg("accent", editor ? "Post-processing prompt" : "Codex Voice Settings")],
        context: [theme.fg("muted", help)],
        content,
        focusedRow,
        priorityRows: [focusedRow],
      });
      mouse.setLayout({ width, nativeHeight: content.length, rows: frame.contentRows });
      return frame.lines;
    },
    invalidate() {
      control.invalidate();
      rule.invalidate();
      mouse.clear();
    },
    handleInput(data) {
      if (signal.aborted || isKeyRelease(data)) return;
      mouse.clear();
      if (matchesKey(data, "ctrl+c") || (editor && keybindings.matches(data, "tui.select.cancel"))) complete(undefined);
      else control.handleInput(data);
      if (!signal.aborted) tui.requestRender();
    },
    handleMouse(event) {
      if (signal.aborted) return;
      const result = mouse.handleMouse(event);
      if (result && !signal.aborted) tui.requestRender();
      return result;
    },
  };
}

function settingsList(
  ctx: ExtensionCommandContext,
  settings: VoiceSettings,
  levels: ModelThinkingLevel[],
  selected: Field,
  signal: AbortSignal,
  source: "menu" | "command",
) {
  const items: (SettingItem & { id: Field })[] = [
    {
      id: "enabled",
      label: "Post-processing",
      currentValue: settings.enabled ? "On" : "Off",
      values: ["Off", "On"],
      description: "Correct the transcript before inserting it. This makes an extra model request.",
    },
    {
      id: "model",
      label: "Model",
      currentValue: levels.length ? sanitizeTerminalText(settings.model) : "Unavailable · Select…",
      values: ["Select…"],
      description: "Choose a model for Post-processing only. Your chat model stays the same.",
    },
    {
      id: "thinkingLevel",
      label: "Thinking level",
      currentValue: levels.includes(settings.thinkingLevel) ? settings.thinkingLevel : "Unavailable",
      values: levels,
      description: levels.length ? `Supported levels: ${levels.join(", ")}.` : "Select an available model first.",
    },
    {
      id: "context",
      label: "Context",
      currentValue: settings.context === "recent" ? "Recent conversation" : "None",
      values: ["None", "Recent conversation"],
      description: "Include the working directory name and recent conversation, or send neither.",
    },
    {
      id: "prompt",
      label: "Prompt",
      currentValue: sanitizeTerminalText(settings.prompt),
      values: ["Edit…"],
      description: "Edit the instructions sent with each transcript.",
    },
  ];
  return runCustomInteraction<Change | "back" | undefined>(ctx, {
    signal,
    blocked: { kind: "question", message: "Codex Voice settings" },
    create: (ui) => {
      const { theme, complete, keybindings } = ui;
      const cancel = keybindings.getKeys("tui.select.cancel");
      const hint = formatInteractionHints(keybindings, [
        { bindings: ["tui.select.confirm"], keys: ["space"], label: "change" },
        { keys: source === "menu" ? cancel : [], excludeKeys: ["ctrl+c"], label: "back" },
        { keys: source === "menu" ? ["ctrl+c"] : [...cancel, "ctrl+c"], label: "close" },
      ]);
      const list = new SettingsList(
        items,
        items.length,
        {
          ...getSettingsListTheme(),
          label: (text, selected) => (selected ? theme.fg("accent", text) : text),
          value: (text, selected) => theme.fg(selected ? "accent" : "muted", text),
          description: (text) => theme.fg("muted", text),
          get cursor() {
            return theme.fg("accent", "→ ");
          },
          hint: () => theme.fg("dim", `  ${hint}`),
        },
        (id, value) => complete({ id: id as Field, value }),
        () => complete("back"),
      );
      list.selectItem(selected);
      return framed(ui, list);
    },
  });
}

function disclosure(settings: VoiceSettings): string {
  const context =
    settings.context === "recent"
      ? "Includes the working directory name and up to 4 recent visible user/assistant messages (2,000 characters total). This may include sensitive information."
      : "No conversation or working directory name is included.";
  return `When enabled, each successful transcription sends the prompt and transcript to ${sanitizeTerminalText(settings.model)}. ${context} This extra request may use quota or incur charges.`;
}

export async function showVoiceSettings(
  ctx: ExtensionCommandContext,
  initial: VoiceSettings,
  save: (settings: VoiceSettings) => Promise<void>,
  signal: AbortSignal,
  source: "menu" | "command" = "command",
): Promise<"back" | undefined> {
  if (signal.aborted || ctx.mode !== "tui" || !ctx.hasUI) return;
  let settings = initial;
  let selected: Field = "enabled";
  function notify(message: string) {
    if (signal.aborted) return;
    try {
      ctx.ui.notify(message, "error");
    } catch {}
  }

  while (!signal.aborted) {
    const models = availableModels(ctx);
    const currentModel = models.find((model) => modelRef(model) === settings.model);
    const levels = currentModel ? getSupportedThinkingLevels(currentModel) : [];
    const action = await settingsList(ctx, settings, levels, selected, signal, source);
    if (signal.aborted || action.kind !== "completed" || !action.value) return;
    if (action.value === "back") return "back";
    const { id, value } = action.value;
    selected = id;
    const next = { ...settings };
    if (id === "enabled") next.enabled = !settings.enabled;
    if (id === "context") next.context = value === "None" ? "none" : "recent";
    if (id === "thinkingLevel") {
      const level = levels.find((level) => level === value);
      if (!level || level === settings.thinkingLevel) continue;
      next.thinkingLevel = level;
    }
    if (id === "prompt") {
      const prompt = await runCustomInteraction<string | undefined>(ctx, {
        signal,
        blocked: { kind: "question", message: "Edit Post-processing prompt" },
        create: (ui) => {
          const editor = new Editor(ui.tui, {
            borderColor: (text) => ui.theme.fg("borderMuted", text),
            selectList: getSelectListTheme(),
          });
          editor.setText(settings.prompt.split(/\r?\n/).map(sanitizeTerminalText).join("\n"));
          editor.onSubmit = ui.complete;
          return framed(ui, editor);
        },
      });
      if (signal.aborted || prompt.kind !== "completed") return;
      if (prompt.value === undefined || prompt.value === settings.prompt) continue;
      if (!prompt.value.trim()) {
        notify("The Post-processing prompt cannot be empty.");
        continue;
      }
      next.prompt = prompt.value;
    }

    const enabling = !settings.enabled && next.enabled;
    let supported = levels;
    if (id === "model" || (enabling && !currentModel)) {
      if (!models.length) {
        notify("No models are available for Post-processing in this session.");
        continue;
      }
      const choice = await runModelSelector(ctx, {
        models,
        currentModel,
        lines: ["Post-processing only · Does not change the chat model."],
        signal,
      });
      if (signal.aborted) return;
      if (choice.kind === "closed" && choice.reason === "back") continue;
      if (choice.kind !== "selected" && choice.kind !== "saveDefault") return;
      next.model = modelRef(choice.model);
      supported = getSupportedThinkingLevels(choice.model);
    }
    const confirmations: string[] = [];
    if ((id === "model" || enabling) && !supported.includes(next.thinkingLevel)) {
      if (!supported.length) {
        notify("This model has no supported thinking levels.");
        continue;
      }
      next.thinkingLevel = supported[0];
      confirmations.push(`Thinking level ${settings.thinkingLevel} is unavailable. Use ${next.thinkingLevel} instead?`);
    }
    if (id === "model" && next.model === settings.model && !confirmations.length) continue;
    if (enabling || next.context !== settings.context || next.model.split("/")[0] !== settings.model.split("/")[0]) {
      confirmations.push(disclosure(next));
    }
    if (confirmations.length) {
      const confirmed = await ctx.ui.confirm("Change Post-processing settings?", confirmations.join("\n"), { signal });
      if (!confirmed || signal.aborted) continue;
    }
    try {
      await save(next);
      settings = next;
    } catch {
      notify("Codex Voice settings were not saved. The previous values were restored.");
    }
  }
}
