import { statSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, isKeyRepeat, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { record, transcribe } from "./audio.js";

const shortcut = "alt+m";

async function dictate(ctx: ExtensionContext, controller: AbortController): Promise<void> {
  const { signal } = controller;
  const model = join(getAgentDir(), "pi-stt", "model.bin");
  if (!statSync(model, { throwIfNoEntry: false })?.isFile()) {
    ctx.ui.notify(
      `Install a multilingual whisper.cpp model at ${model} before recording. See the pi-stt README.`,
      "error",
    );
    return;
  }

  const result = await ctx.ui.custom<string | Error>(
    (tui, theme, keys, done) => {
      const confirm = keys.getKeys("tui.select.confirm")[0];
      const cancel = keys.getKeys("tui.select.cancel")[0];
      const stopHint = confirm ? `${confirm} or Alt+M to stop` : "Alt+M to stop";
      const cancelHint = cancel ? `${cancel} to cancel` : "";
      const recording = record(signal);
      let phase = "Recording";
      const finish = (value: string | Error) => {
        phase = "Finished";
        done(value);
      };
      recording.audio
        .then((audio) => {
          signal.throwIfAborted();
          phase = "Transcribing";
          tui.requestRender();
          return transcribe(audio, model, signal);
        })
        .then(finish, finish);

      return {
        render(width) {
          const hints = [phase === "Recording" && stopHint, cancelHint].filter(Boolean).join(" · ");
          return [truncateToWidth(theme.fg("accent", `${phase}… `) + theme.fg("muted", hints), width)];
        },
        invalidate() {},
        handleInput(data) {
          if (isKeyRelease(data) || isKeyRepeat(data)) return;
          if (keys.matches(data, "tui.select.cancel")) controller.abort();
          else if (phase === "Recording" && (keys.matches(data, "tui.select.confirm") || matchesKey(data, shortcut))) {
            phase = "Stopping";
            recording.stop();
            tui.requestRender();
          }
        },
        dispose() {
          if (phase !== "Finished") controller.abort();
        },
      };
    },
    { overlay: true, overlayOptions: { anchor: "bottom-center", width: "100%", margin: { bottom: 1 } } },
  );
  if (signal.aborted) return;
  if (result instanceof Error) ctx.ui.notify(result.message, "error");
  else if (!result) ctx.ui.notify("No speech detected. Check the microphone and try again.", "warning");
  else ctx.ui.pasteToEditor(result);
}

export default function stt(pi: ExtensionAPI): void {
  let active: { controller: AbortController; finished: Promise<void> } | undefined;

  async function start(ctx: ExtensionContext) {
    if (ctx.mode !== "tui" || !ctx.hasUI) throw new Error("/stt requires the interactive Pi editor.");
    if (active) return;
    const controller = new AbortController();
    const finished = dictate(ctx, controller);
    active = { controller, finished };
    try {
      await finished;
    } finally {
      controller.abort();
      active = undefined;
    }
  }

  const description = "Dictate into the editor with local Whisper (Alt+M)";
  pi.registerShortcut(shortcut, { description, handler: start });
  pi.registerCommand("stt", {
    description,
    async handler(args, ctx) {
      if (args.trim()) throw new Error("Usage: /stt (no arguments).");
      await start(ctx);
    },
  });
  pi.on("session_shutdown", async () => {
    active?.controller.abort();
    await active?.finished;
  });
}
