import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Microphone, record } from "./audio/recorder.js";
import { TranscriptionError, transcribe } from "./audio/transcribe.js";
import { recordingOverlay } from "./ui/recording-overlay.js";

type ProcessText = (text: string, signal: AbortSignal) => Promise<string>;
type Result = { text: string; fallback?: boolean } | { error: unknown } | undefined;

async function withDeadline(parent: AbortSignal, ms: number, work: (signal: AbortSignal) => Promise<string>) {
  parent.throwIfAborted();
  const deadline = new AbortController();
  const signal = AbortSignal.any([parent, deadline.signal]);
  const interrupted = Promise.withResolvers<never>();
  const abort = () => interrupted.reject(signal.reason);
  signal.addEventListener("abort", abort);
  const timer = setTimeout(() => deadline.abort(new DOMException("Timed out", "TimeoutError")), ms);
  try {
    return await Promise.race([interrupted.promise, work(signal)]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

export async function dictate(
  ctx: ExtensionContext,
  device: Microphone,
  controller: AbortController,
  processText?: ProcessText,
) {
  const { signal } = controller;
  let recording: Promise<Blob> | undefined;
  const result = await ctx.ui.custom<Result>(
    (tui, theme, _keys, done) => {
      const mic = record(device, signal);
      recording = mic.audio;
      let settled = false;
      const cancel = () => {
        if (!settled) controller.abort();
      };
      const overlay = recordingOverlay(tui, theme, mic, cancel);
      const finish = (value: Result) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", cancelled);
        done(value);
      };
      const cancelled = () => finish(undefined);
      signal.addEventListener("abort", cancelled);

      async function run(): Promise<Result> {
        const audio = await mic.audio;
        signal.throwIfAborted();
        overlay.setStage("Transcribing…");
        const text = await withDeadline(signal, 30_000, (request) => transcribe(ctx.modelRegistry, audio, request));
        signal.throwIfAborted();
        if (!processText) return { text };
        overlay.setStage("Post-processing…");
        try {
          return { text: await withDeadline(signal, 5_000, (request) => processText(text, request)) };
        } catch {
          signal.throwIfAborted();
          return { text, fallback: true };
        }
      }

      void run().then(finish, (error) => {
        if (error instanceof DOMException && error.name === "TimeoutError") {
          finish({
            error: new TranscriptionError("Transcription timed out. The clip may already have reached ChatGPT."),
          });
        } else finish({ error });
      });
      return overlay;
    },
    { overlay: true, overlayOptions: { width: 36, anchor: "bottom-center", margin: { bottom: 4 } } },
  );
  if (signal.aborted) await recording?.catch(() => {});
  return result;
}
