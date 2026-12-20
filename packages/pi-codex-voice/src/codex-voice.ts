import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRepeat } from "@earendil-works/pi-tui";
import type { EditorHandoff } from "@narumitw/pi-tui-kit";
import { microphonePicker } from "./audio/microphone.js";
import { RecordingError } from "./audio/recorder.js";
import { checkLogin, TranscriptionError } from "./audio/transcribe.js";
import { dictate } from "./dictation.js";
import { postProcess } from "./post-processing/core.js";
import { getContext } from "./post-processing/pi-context.js";
import { createGenerator } from "./post-processing/pi-model.js";
import { createSettingsStore, DEFAULT_SETTINGS, type VoiceSettings } from "./settings.js";

function notify(ctx: ExtensionContext, message: string, type: "warning" | "error") {
  try {
    if (ctx.hasUI) ctx.ui.notify(message, type);
  } catch {}
}

function processor(ctx: ExtensionContext, settings: VoiceSettings) {
  if (!settings.enabled) return undefined;
  return (text: string, signal: AbortSignal) =>
    postProcess(
      { text, prompt: settings.prompt, context: getContext(ctx, settings.context), signal },
      createGenerator(ctx, settings.model, settings.thinkingLevel),
    );
}

export default function codexVoice(pi: ExtensionAPI) {
  const store = createSettingsStore();
  const microphones = microphonePicker();
  let settings = DEFAULT_SETTINGS;
  let active: AbortController | undefined;
  let editorHandoff: EditorHandoff = {};
  let unsubscribe: (() => void) | undefined;
  let repeated = false;

  function reset() {
    const pending = active;
    active = undefined;
    pending?.abort();
    repeated = false;
    microphones.reset();
    settings = DEFAULT_SETTINGS;
    const release = unsubscribe;
    unsubscribe = undefined;
    release?.();
  }

  pi.on("session_start", async (_event, ctx) => {
    editorHandoff.retired = true;
    editorHandoff = {};
    reset();
    if (ctx.mode !== "tui") return;
    const release = ctx.ui.onTerminalInput((data) => {
      repeated = isKeyRepeat(data);
    });
    const listener = () => release();
    unsubscribe = listener;
    const loaded = await store.load();
    if (unsubscribe !== listener) return;
    settings = loaded.settings;
    if (loaded.warning) notify(ctx, loaded.warning, "warning");
  });
  pi.on("session_shutdown", async (event) => {
    if (event.reason === "quit") editorHandoff.retired = true;
    reset();
    await Promise.all([store.flush(), editorHandoff.pending]);
  });

  async function run(ctx: ExtensionContext, action: (controller: AbortController) => Promise<void>) {
    if (ctx.mode !== "tui" || !ctx.hasUI) {
      notify(ctx, "Codex Voice requires the interactive terminal.", "warning");
      return;
    }
    if (active) return;
    const controller = new AbortController();
    active = controller;
    try {
      await action(controller);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof RecordingError) microphones.reset();
      const message =
        error instanceof RecordingError || error instanceof TranscriptionError
          ? error.message
          : "Codex Voice failed. Check your settings and try again.";
      notify(ctx, message, "error");
    } finally {
      controller.abort();
      if (active === controller) active = undefined;
    }
  }

  async function start(ctx: ExtensionContext, controller: AbortController) {
    const { signal } = controller;
    const processText = processor(ctx, settings);
    checkLogin(ctx.modelRegistry);
    const device = await microphones.chooseMicrophone(ctx, signal);
    if (!device || signal.aborted) return;
    const result = await dictate(ctx, device, controller, processText);
    if (!result || signal.aborted) return;
    if ("error" in result) throw result.error;
    ctx.ui.pasteToEditor(result.text);
    if (result.fallback && !signal.aborted) {
      notify(ctx, "Post-processing failed or timed out. Inserted the original transcript.", "warning");
    }
  }

  pi.registerShortcut("f8", {
    description: "Codex Voice: dictate into the editor (F8 to record, Esc to cancel)",
    handler: (ctx) => {
      if (!repeated) return run(ctx, (controller) => start(ctx, controller));
    },
  });
  pi.registerCommand("codex-voice", {
    description: "Open the Codex Voice menu to record or change settings",
    getArgumentCompletions: (prefix) =>
      "settings".startsWith(prefix) ? [{ value: "settings", label: "settings" }] : null,
    handler: async (args, ctx) => {
      const route = args.trim();
      if (route && route !== "settings") {
        notify(ctx, "Use /codex-voice or /codex-voice settings.", "warning");
        return;
      }
      return run(ctx, async (controller) => {
        const { signal } = controller;
        const save = async (next: VoiceSettings) => {
          signal.throwIfAborted();
          await store.save(next);
          if (!signal.aborted) settings = next;
        };
        const externalEditorCommand = pi.getSettings().externalEditor;
        if (route === "settings") {
          const { showVoiceSettings } = await import("./ui/settings-screen.js");
          if (!signal.aborted)
            await showVoiceSettings(ctx, settings, save, signal, "command", externalEditorCommand, editorHandoff);
          return;
        }
        const { showVoiceMenu } = await import("./ui/menu.js");
        if (signal.aborted) return;
        const record = await showVoiceMenu(ctx, () => settings, save, signal, externalEditorCommand, editorHandoff);
        if (record && !signal.aborted) await start(ctx, controller);
      });
    },
  });
}
