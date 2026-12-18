import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const maxSeconds = 120;
const sampleRate = 16_000;
const bytesPerSecond = sampleRate * 2;

function microphone(): string[] {
  if (process.platform === "linux") return ["-f", "pulse", "-i", "default"];
  if (process.platform === "darwin") return ["-f", "avfoundation", "-i", ":default"];
  throw new Error("Voice input requires Linux, WSLg, or macOS.");
}

function failure(error: unknown, command: string, message: string): Error {
  if (error instanceof Error && "code" in error && error.code === "ENOENT") {
    return new Error(`Install ${command} and make sure it is on PATH.`);
  }
  return new Error(message);
}

export function record(signal: AbortSignal) {
  const args = [
    "-loglevel",
    "error",
    "-t",
    String(maxSeconds),
    ...microphone(),
    "-af",
    "silenceremove=start_periods=1:start_duration=0.05:start_threshold=-55dB:start_silence=0.2",
    "-ar",
    String(sampleRate),
    "-ac",
    "1",
    "-f",
    "wav",
    "pipe:1",
  ];
  const recorder = run("ffmpeg", args, {
    encoding: "buffer",
    maxBuffer: bytesPerSecond * (maxSeconds + 1),
    timeout: (maxSeconds + 5) * 1000,
    killSignal: "SIGKILL",
    signal,
  });
  const { child } = recorder;
  child.stdin?.on("error", () => child.kill("SIGKILL"));
  let deadline: NodeJS.Timeout | undefined;
  return {
    stop() {
      if (deadline || child.exitCode !== null) return;
      child.stdin?.end("q");
      deadline = setTimeout(() => child.kill("SIGKILL"), 3000);
    },
    audio: recorder
      .then(({ stdout }) => stdout)
      .catch((error) => {
        throw failure(error, "ffmpeg", "Recording failed. Check FFmpeg and access to the default microphone.");
      })
      .finally(() => clearTimeout(deadline)),
  };
}

export async function transcribe(audio: Buffer, model: string, signal: AbortSignal): Promise<string> {
  if (audio.length < bytesPerSecond / 10) return "";
  const args = [
    "-m",
    model,
    "-l",
    "auto",
    "--prompt",
    "以下是繁體中文的語音輸入。",
    "-np",
    "-nt",
    "-f",
    "-",
    "-of",
    "stdout",
  ];
  const whisper = run("whisper-cli", args, { signal, timeout: 120_000, killSignal: "SIGKILL", maxBuffer: 256 * 1024 });
  whisper.child.stdin?.on("error", () => whisper.child.kill("SIGKILL"));
  whisper.child.stdin?.end(audio);
  try {
    const { stdout } = await whisper;
    const text = stdout.replace(/\p{Cc}+/gu, " ").trim();
    return text === "[BLANK_AUDIO]" ? "" : text;
  } catch (error) {
    throw failure(error, "whisper-cli (whisper.cpp)", "Transcription failed. Check whisper-cli and the Whisper model.");
  }
}
