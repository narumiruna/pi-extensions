import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, isKeyRepeat, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { microphones, RecordingError, record } from "./recorder.js";
import { checkLogin, TranscriptionError, transcribe } from "./transcribe.js";

type Result = { text: string } | { error: unknown } | undefined;

async function dictate(ctx: ExtensionContext, device: string, controller: AbortController) {
  const { signal } = controller;
  let recording: Promise<Blob> | undefined;
  // An overlay keeps the editor and its cursor intact while we own the keyboard.
  const result = await ctx.ui.custom<Result>(
    (tui, theme, _keys, done) => {
      const mic = record(device, signal);
      recording = mic.audio;
      let uploading = false;
      let meter = "·".repeat(16);
      const refresh = setInterval(() => {
        if (mic.seconds && !mic.stopping) {
          const level = mic.takeLevel();
          meter = meter.slice(1) + (level === 0 ? "·" : "▁▂▃▄▅▆▇█"[Math.min(7, Math.round(10 * level))]);
        }
        tui.requestRender();
      }, 120);
      let timeout: NodeJS.Timeout | undefined;
      const cancel = () => done(undefined);
      signal.addEventListener("abort", cancel, { once: true });

      void mic.audio
        .then(async (audio) => {
          signal.throwIfAborted();
          uploading = true;
          clearInterval(refresh);
          tui.requestRender();
          timeout = setTimeout(() => {
            done({
              error: new TranscriptionError("Transcription timed out. The clip may already have reached ChatGPT."),
            });
            controller.abort();
          }, 30_000);
          return transcribe(ctx.modelRegistry, audio, signal);
        })
        .then(
          (text) => {
            if (!signal.aborted) done({ text });
          },
          (error) => {
            if (!signal.aborted) done({ error });
          },
        );

      return {
        render(width) {
          if (width < 4) return [];
          const inner = width - 3;
          const row = (left: string, right = "") => {
            const gap = Math.max(0, inner - visibleWidth(left) - visibleWidth(right));
            const body = truncateToWidth(left + " ".repeat(gap) + right, inner, "…", true);
            return theme.bg("customMessageBg", `${theme.fg("accent", "▏ ")}${body} `);
          };
          const cancelHint = `Esc${theme.fg("muted", " Cancel")}`;
          if (mic.stopping || !mic.seconds) {
            const status = uploading ? "Transcribing…" : mic.stopping ? "Stopping…" : "Opening microphone…";
            return [row(theme.fg("accent", status)), row(cancelHint)];
          }

          const seconds = Math.floor(mic.seconds);
          const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
          const label = `${theme.fg("error", "● REC")}  ${clock}`;
          const bars = Math.min(meter.length, Math.max(0, inner - visibleWidth(label) - 1));
          const wave =
            seconds >= 2 && meter === "·".repeat(16) && bars >= 6
              ? theme.fg("warning", "Silent")
              : theme.fg("accent", meter.slice(meter.length - bars));
          const keys = inner >= 32 ? "F8 / Enter" : "F8";
          const action = inner >= 24 ? " Transcribe" : inner >= 18 ? " Stop" : "";
          return [row(label, wave), row(keys + theme.fg("muted", action), inner >= 13 ? cancelHint : "Esc")];
        },
        handleInput(data) {
          if (isKeyRelease(data) || isKeyRepeat(data)) return;
          if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) controller.abort();
          else if (!mic.stopping && mic.seconds > 0 && (matchesKey(data, "f8") || matchesKey(data, "enter"))) {
            mic.stop();
            tui.requestRender();
          }
        },
        invalidate() {},
        dispose() {
          clearInterval(refresh);
          clearTimeout(timeout);
          signal.removeEventListener("abort", cancel);
        },
      };
    },
    { overlay: true, overlayOptions: { width: 36, anchor: "bottom-center", margin: { bottom: 4 } } },
  );
  // Restore the editor immediately on Esc, but keep the start guard until FFmpeg closes.
  if (signal.aborted) await recording?.catch(() => {});
  return result;
}

export default function codexVoice(pi: ExtensionAPI) {
  let device: string | undefined;
  let active: AbortController | undefined;
  let unsubscribe: (() => void) | undefined;
  let repeated = false;

  async function start(ctx: ExtensionContext) {
    if (ctx.mode !== "tui") {
      if (ctx.hasUI) ctx.ui.notify("Codex Voice requires the interactive terminal.", "warning");
      return;
    }
    if (active) return;
    const controller = new AbortController();
    const { signal } = controller;
    active = controller;
    try {
      checkLogin(ctx.modelRegistry);
      if (!device) {
        const devices = await microphones(signal);
        signal.throwIfAborted();
        const selected = await ctx.ui.select(
          "Codex Voice · Choose a microphone to start recording\nTranscription uploads audio using your Codex login and may use quota.",
          devices,
          { signal, blockedKind: "permission" },
        );
        if (!selected || signal.aborted) return;
        device = selected;
      }
      const result = await dictate(ctx, device, controller);
      if (!result || active !== controller) return;
      if ("error" in result) throw result.error;
      if (!signal.aborted) ctx.ui.pasteToEditor(result.text);
    } catch (error) {
      if (active !== controller) return;
      if (error instanceof RecordingError) device = undefined;
      if (error instanceof RecordingError || error instanceof TranscriptionError) ctx.ui.notify(error.message, "error");
      else if (!signal.aborted)
        ctx.ui.notify("Codex Voice failed. Check FFmpeg, your Codex login, and connectivity.", "error");
    } finally {
      controller.abort();
      if (active === controller) active = undefined;
    }
  }

  const description = "Codex Voice: dictate into the editor (F8 to record, Esc to cancel)";
  // Pi dispatches shortcuts without the original input. Observe repeats without consuming other components' keys.
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    unsubscribe?.();
    unsubscribe = ctx.ui.onTerminalInput((data) => {
      repeated = isKeyRepeat(data);
    });
  });
  pi.registerShortcut("f8", {
    description,
    handler: (ctx) => {
      if (!repeated) return start(ctx);
    },
  });
  pi.registerCommand("voice", {
    description,
    handler: async (args, ctx) => {
      if (!args.trim()) return start(ctx);
      if (ctx.hasUI) ctx.ui.notify("Use /voice without arguments.", "warning");
    },
  });
  pi.on("session_shutdown", () => {
    unsubscribe?.();
    unsubscribe = undefined;
    repeated = false;
    const pending = active;
    active = undefined;
    device = undefined;
    pending?.abort();
  });
}
