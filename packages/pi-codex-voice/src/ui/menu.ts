import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { defineMenu, type EditorHandoff, runMenu, sanitizeTerminalText } from "@narumitw/pi-tui-kit";
import type { VoiceSettings } from "../settings.js";
import { showVoiceSettings } from "./settings-screen.js";

export async function showVoiceMenu(
  ctx: ExtensionCommandContext,
  getSettings: () => VoiceSettings,
  save: (settings: VoiceSettings) => Promise<void>,
  signal: AbortSignal,
  externalEditorCommand?: string,
  editorHandoff?: EditorHandoff,
): Promise<boolean> {
  let record = false;
  const menu = defineMenu<VoiceSettings, "main", "record" | "settings">({
    start: "main",
    screens: {
      main: ({ state }) => ({
        kind: "actions",
        title: "Codex Voice",
        lines: [`Post-processing: ${state.enabled ? "On" : "Off"}`, `Model: ${sanitizeTerminalText(state.model)}`],
        items: [
          { id: "record", label: "Start Recording", description: "F8 in editor", action: "record" },
          { id: "settings", label: "Settings", action: "settings" },
        ],
        hint: "close",
      }),
    },
    actions: {
      record: () => {
        record = true;
        return { kind: "close" };
      },
      settings: async ({ state, signal }) => {
        const result = await showVoiceSettings(ctx, state, save, signal, "menu", externalEditorCommand, editorHandoff);
        return { kind: result === "back" ? "stay" : "close" };
      },
    },
  });
  const result = await runMenu(ctx, menu, {
    getState: getSettings,
    signal,
    onError: () => {
      if (!signal.aborted) ctx.ui.notify("Could not open the Codex Voice menu.", "error");
    },
  });
  return result.kind === "closed" && record;
}
