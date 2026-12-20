import { execFile, spawn } from "node:child_process";

const RATE = 24_000;
const BYTES_PER_SECOND = RATE * 2;
const HEADER = 44;
const RIFF_OVERHEAD = HEADER - 8;
const MAX_PCM_BYTES = 0xffff_fffe - RIFF_OVERHEAD;

export class RecordingError extends Error {}

export type Microphone = { name: string; index?: number };

function avFoundationDevices(stderr: string) {
  const devices: Microphone[] = [];
  let audio = false;
  for (const line of stderr.split(/\r?\n/)) {
    const entry = line.replace(/^\[AVFoundation [^\]]+\] /, "");
    if (entry.startsWith("AVFoundation ")) audio = entry === "AVFoundation audio devices:";
    if (!audio) continue;
    const match = /^\[(\d+)\] (.+)$/.exec(entry);
    if (!match?.[2].trim() || /\p{Cc}/u.test(match[2])) continue;
    const index = Number(match[1]);
    if (index <= 0x7fff_ffff) devices.push({ index, name: match[2] });
  }
  return devices;
}

function directShowDevices(stderr: string) {
  const names = Array.from(stderr.matchAll(/"([^"\r\n]+)" \(audio\)/g), (match) => match[1]);
  return [...new Set(names)].filter((name) => !/\p{Cc}/u.test(name)).map((name) => ({ name }));
}

export function microphones(signal: AbortSignal): Promise<Microphone[]> {
  const mac = process.platform === "darwin";
  return new Promise((resolve, reject) => {
    execFile(
      mac ? "ffmpeg" : "ffmpeg.exe",
      mac
        ? ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""]
        : ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"],
      { windowsHide: true, timeout: 5000, signal },
      (error, _stdout, stderr) => {
        if (signal.aborted) return reject(signal.reason);
        if (error?.code === "ENOENT") {
          return reject(
            new RecordingError(
              mac ? "Install FFmpeg and put ffmpeg on PATH." : "Install Windows FFmpeg and put ffmpeg.exe on PATH.",
            ),
          );
        }
        if (error && (error.killed || error.signal || typeof error.code !== "number")) {
          return reject(new RecordingError("Could not list microphones. Check FFmpeg and try again."));
        }
        const devices = mac ? avFoundationDevices(stderr) : directShowDevices(stderr);
        if (devices.length) return resolve(devices);
        if (!mac)
          return reject(
            new RecordingError("No DirectShow microphone found. Check Windows sound settings and ffmpeg.exe."),
          );
        if (/Unknown input format.*avfoundation/i.test(stderr)) {
          return reject(new RecordingError("Install FFmpeg with AVFoundation input support."));
        }
        reject(new RecordingError("No AVFoundation microphone found. Check Sound > Input in macOS System Settings."));
      },
    );
  });
}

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

export function record(device: Microphone, signal: AbortSignal) {
  signal.throwIfAborted();
  const chunks: Buffer<ArrayBuffer>[] = [];
  const mac = device.index !== undefined;
  const input = mac
    ? ["avfoundation", "-i", `:${device.index}`]
    : ["dshow", "-audio_buffer_size", "100", "-i", `audio=${device.name}`];
  const child = spawn(
    mac ? "ffmpeg" : "ffmpeg.exe",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      ...input,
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
  const unavailable = mac
    ? "Could not record. Check the input device and your terminal's access in System Settings > Privacy & Security > Microphone."
    : "Could not record. Check Windows microphone access and close other recording apps.";
  let timer = setTimeout(() => fail(unavailable), 10_000);

  function stop() {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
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
