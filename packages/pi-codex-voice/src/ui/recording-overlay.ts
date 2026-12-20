import type { Theme } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, isKeyRepeat, matchesKey, type TUI, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { record } from "../audio/recorder.js";

export function recordingOverlay(tui: TUI, theme: Theme, mic: ReturnType<typeof record>, cancel: () => void) {
  let stage: string | undefined;
  let meter = "·".repeat(16);
  const refresh = setInterval(() => {
    if (mic.seconds && !mic.stopping) {
      const level = mic.takeLevel();
      meter = meter.slice(1) + (level === 0 ? "·" : "▁▂▃▄▅▆▇█"[Math.min(7, Math.round(10 * level))]);
    }
    tui.requestRender();
  }, 120);

  return {
    setStage(value: "Transcribing…" | "Post-processing…") {
      stage = value;
      clearInterval(refresh);
      tui.requestRender();
    },
    render(width: number) {
      if (width < 4) return [];
      const inner = width - 3;
      const row = (left: string, right = "") => {
        const gap = Math.max(0, inner - visibleWidth(left) - visibleWidth(right));
        const body = truncateToWidth(left + " ".repeat(gap) + right, inner, "…", true);
        return theme.bg("customMessageBg", `${theme.fg("accent", "▏ ")}${body} `);
      };
      const cancelHint = `Esc${theme.fg("muted", " Cancel")}`;
      if (stage || mic.stopping || !mic.seconds) {
        const status = stage ?? (mic.stopping ? "Stopping…" : "Opening microphone…");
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
    handleInput(data: string) {
      if (isKeyRelease(data) || isKeyRepeat(data)) return;
      if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) cancel();
      else if (!stage && !mic.stopping && mic.seconds > 0 && (matchesKey(data, "f8") || matchesKey(data, "enter"))) {
        mic.stop();
        tui.requestRender();
      }
    },
    invalidate() {},
    dispose() {
      clearInterval(refresh);
      cancel();
    },
  };
}
