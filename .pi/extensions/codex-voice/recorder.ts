import { execFile, spawn } from "node:child_process";

const RATE = 24_000;
const BYTES_PER_SECOND = RATE * 2;
const HEADER = 44;
const RIFF_OVERHEAD = HEADER - 8;
// PCM16 ends on an even byte boundary. RIFF stores file size minus eight as a uint32.
const MAX_PCM_BYTES = 0xffff_fffe - RIFF_OVERHEAD;

export class RecordingError extends Error {}

export function microphones(signal: AbortSignal): Promise<string[]> {
  return new Promise((resolve, reject) => {
    // DirectShow lists devices on stderr and exits nonzero for the dummy input.
    execFile(
      "ffmpeg.exe",
      ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"],
      { windowsHide: true, timeout: 5000, signal },
      (error, _stdout, stderr) => {
        const devices = Array.from(stderr.matchAll(/"([^"\r\n]+)" \(audio\)/g), (match) => match[1]).filter(
          (name) => !/\p{Cc}/u.test(name),
        );
        if (devices.length) resolve([...new Set(devices)]);
        else if (error?.code === "ENOENT")
          reject(new RecordingError("Install Windows FFmpeg and put ffmpeg.exe on PATH."));
        else reject(new RecordingError("No DirectShow microphone found. Check Windows sound settings and ffmpeg.exe."));
      },
    );
  });
}

// FFmpeg cannot seek back to write the final WAV length on a pipe.
function wav(chunks: Buffer<ArrayBuffer>[], bytes: number) {
  const buffer = Buffer.alloc(HEADER);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(bytes + RIFF_OVERHEAD, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(RATE, 24);
  buffer.writeUInt32LE(BYTES_PER_SECOND, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(bytes, 40);
  return new Blob([buffer, ...chunks], { type: "audio/wav" });
}

export function record(device: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const chunks: Buffer<ArrayBuffer>[] = [];
  const child = spawn(
    "ffmpeg.exe",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "dshow",
      "-audio_buffer_size",
      "100",
      "-i",
      `audio=${device}`,
      "-ac",
      "1",
      "-ar",
      String(RATE),
      "-f",
      "s16le",
      "-flush_packets",
      "1",
      "pipe:1",
    ],
    { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
  );

  let bytes = 0;
  let peak = 0;
  let silent = true;
  let stopping = false;
  let failure: string | undefined;
  const unavailable = "Could not record. Check Windows microphone access and close other recording apps.";
  let timer = setTimeout(() => fail(unavailable), 10_000);

  function stop() {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    // A graceful quit also reaches FFmpeg through a Windows launcher under WSL.
    child.stdin.end("q\n");
    timer = setTimeout(() => child.kill("SIGKILL"), 2000);
  }

  function fail(message: string) {
    failure ??= message;
    stop();
  }

  signal.addEventListener("abort", stop, { once: true });
  child.stdin.on("error", () => fail(unavailable));
  child.stdout.on("error", () => fail(unavailable));
  child.stdout.on("data", (chunk: Buffer<ArrayBuffer>) => {
    if (signal.aborted || failure || !chunk.length) return;
    if (bytes + chunk.length > MAX_PCM_BYTES) return fail("Recording exceeds the WAV size limit. Try a shorter clip.");
    if (bytes === 0 && !stopping) clearTimeout(timer);
    // A pipe can split a PCM16 sample across chunks. Rejoin it only for metering.
    const samples = bytes % 2 ? Buffer.concat([chunks[chunks.length - 1].subarray(-1), chunk]) : chunk;
    chunks.push(chunk);
    bytes += chunk.length;
    for (let i = 0; i + 1 < samples.length; i += 2) peak = Math.max(peak, Math.abs(samples.readInt16LE(i)));
    if (peak) silent = false;
  });

  const audio = new Promise<void>((resolve, reject) => {
    child.on("error", () => fail(unavailable));
    child.once("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (signal.aborted) return reject(signal.reason);
      if (failure || !stopping || code !== 0 || bytes % 2) return reject(new RecordingError(failure ?? unavailable));
      if (bytes < BYTES_PER_SECOND / 2)
        return reject(new RecordingError("Recording too short. Speak for at least 0.5s."));
      if (silent) return reject(new RecordingError("Silent audio. Check that the microphone is not muted."));
      resolve();
    });
  }).then(() => wav(chunks, bytes));
  return {
    audio,
    stop,
    get seconds() {
      return bytes / BYTES_PER_SECOND;
    },
    get stopping() {
      return stopping;
    },
    takeLevel() {
      const level = Math.sqrt(peak / 32768);
      peak = 0;
      return level;
    },
  };
}
