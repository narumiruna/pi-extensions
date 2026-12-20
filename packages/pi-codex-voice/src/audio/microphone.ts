import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Microphone, microphones } from "./recorder.js";

function matchingInput(devices: Microphone[], selected: Microphone) {
  const matches = devices.filter((device) => device.index === selected.index);
  return matches.length === 1 && matches[0].name === selected.name ? matches[0] : undefined;
}

function hasUniqueName(devices: Microphone[], selected: Microphone) {
  return devices.filter((device) => device.name === selected.name).length === 1;
}

export function microphonePicker() {
  let cached: Microphone | undefined;

  async function chooseMicrophone(ctx: ExtensionContext, signal: AbortSignal) {
    if (cached && cached.index === undefined) return cached;
    let devices = await microphones(signal);
    signal.throwIfAborted();
    if (cached && hasUniqueName(devices, cached)) {
      const current = matchingInput(devices, cached);
      if (current) return current;
    }

    let changed = cached !== undefined;
    cached = undefined;
    for (;;) {
      const labels = devices.map(({ name, index }) => (index === undefined ? name : `[${index}] ${name}`));
      const prompt = changed
        ? "Microphones changed. Choose again to start recording"
        : "Choose a microphone to start recording";
      const selected = await ctx.ui.select(
        `Codex Voice · ${prompt}\nTranscription uploads audio using your Codex login and may use quota.`,
        labels,
        { signal, blockedKind: "permission" },
      );
      if (!selected || signal.aborted) return;
      const choice = devices[labels.indexOf(selected)];
      if (!choice) return;
      if (choice.index === undefined) {
        cached = choice;
        return choice;
      }

      const latest = await microphones(signal);
      signal.throwIfAborted();
      const current = matchingInput(latest, choice);
      if (current) {
        if (hasUniqueName(devices, choice) && hasUniqueName(latest, choice)) cached = current;
        return current;
      }
      devices = latest;
      changed = true;
    }
  }

  return {
    chooseMicrophone,
    reset() {
      cached = undefined;
    },
  };
}
