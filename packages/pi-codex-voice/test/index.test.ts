import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, expect, test, vi } from "vitest";
import codexVoice from "../src/index.js";

const { spawn, execFile } = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn, execFile }));

const hostPlatform = process.platform;
const platforms = ["win32", "darwin"] as const;
const allPlatforms = ["win32", "linux", "darwin"] as const;

afterEach(() => {
  Object.defineProperty(process, "platform", { value: hostPlatform });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const baseUrl = "https://chatgpt.com/backend-api";
const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "test-account" } };
const apiKey = `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
const f8 = "\x1b[19~";

function avDevices(...inputs: string[]) {
  return ["AVFoundation video devices:", "[1] Camera", "AVFoundation audio devices:", ...inputs]
    .map((line) => `[AVFoundation indev @ 0x1234] ${line}\n`)
    .join("");
}

function listMacOnce(...inputs: string[]) {
  execFile.mockImplementationOnce((_, _args, _options, cb) => cb({ code: 251 }, "", avDevices(...inputs)));
}

function setup(platform: NodeJS.Platform = "win32") {
  Object.defineProperty(process, "platform", { value: platform });
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ text: " 修正 parseConfig " }));
  vi.stubGlobal("fetch", fetch);
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
  });
  execFile.mockImplementation((_bin, _args, _options, cb) => {
    if (platform === "darwin") cb({ code: 251 }, "", avDevices("[1] 麥克風 (USB)"));
    else cb({ code: 1 }, "", '[dshow] "Camera" (video)\r\n[dshow] "麥克風 (USB)" (audio)\r\n');
  });
  spawn.mockReturnValue(child);
  const registry = {
    getAll: () => [{ provider: "openai-codex", baseUrl }],
    getProvider: () => ({ id: "openai-codex", auth: { oauth: {} }, baseUrl }),
    isUsingOAuth: () => true,
    getProviderAuthStatus: () => ({ configured: true }),
    getProviderAuth: vi.fn(async () => ({ auth: { apiKey } })),
  };
  let overlay: { handleInput(data: string): void; render(width: number): string[]; dispose(): void };
  const unsubscribe = vi.fn();
  const ui = {
    onTerminalInput: vi.fn<ExtensionContext["ui"]["onTerminalInput"]>(() => unsubscribe),
    notify: vi.fn(),
    pasteToEditor: vi.fn(),
    select: vi.fn(async (_title: string, options: string[]): Promise<string | undefined> => options[0]),
    custom: vi.fn(
      (factory) =>
        new Promise((resolve) => {
          const plain = (_color: string, s: string) => s;
          overlay = factory({ requestRender() {} }, { fg: plain, bg: plain }, {}, (result: unknown) => {
            overlay.dispose();
            resolve(result);
          });
        }),
    ),
  };
  const ctx = { ui, modelRegistry: registry, mode: "tui", hasUI: true };
  const pi = { registerShortcut: vi.fn(), registerCommand: vi.fn(), on: vi.fn() };
  codexVoice(pi as unknown as ExtensionAPI);
  expect(pi.registerShortcut.mock.calls[0][0]).toBe("f8");
  expect(pi.registerCommand.mock.calls.map(([name]) => name)).toEqual(["codex-voice"]);
  const start = () => pi.registerShortcut.mock.calls[0][1].handler(ctx as unknown as ExtensionContext) as Promise<void>;
  const command = (args = "") => pi.registerCommand.mock.calls[0][1].handler(args, ctx) as Promise<void>;
  const emit = (event: string) => pi.on.mock.calls.find(([name]) => name === event)?.[1]({}, ctx);
  const sessionStart = () => emit("session_start");
  sessionStart();
  const shutdown = () => emit("session_shutdown");
  async function recording(pcm = Buffer.alloc(48_000, 1)) {
    const finished = start();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    child.stdout.write(pcm);
    return { finished, overlay };
  }
  return { ctx, registry, ui, child, fetch, recording, start, command, sessionStart, shutdown, unsubscribe };
}

test("/codex-voice rejects arguments before opening the microphone", async () => {
  const { command, ui } = setup();
  await command("start");
  expect(ui.notify).toHaveBeenCalledWith("Use /codex-voice without arguments.", "warning");
  expect(execFile).not.toHaveBeenCalled();
});

test.each([false, true])(
  "/codex-voice rechecks a replaced macOS input before recording (confirm replacement: %s)",
  async (confirm) => {
    const { command, ui, registry, fetch, child, shutdown } = setup("darwin");
    const first = Promise.withResolvers<string>();
    const retry = Promise.withResolvers<string | undefined>();
    ui.select.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
    listMacOnce("[0] A");
    const finished = command();
    await nextTurn();
    expect(ui.select.mock.calls[0][1]).toEqual(["[0] A"]);
    expect(execFile).toHaveBeenCalledOnce();

    listMacOnce("[0] B");
    first.resolve("[0] A");
    await nextTurn();
    expect(spawn).not.toHaveBeenCalled();
    expect(ui.select.mock.calls[1][0]).toMatch(/changed/i);
    expect(ui.select.mock.calls[1][1]).toEqual(["[0] B"]);
    expect(execFile).toHaveBeenCalledTimes(2);
    expect(registry.getProviderAuth).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(ui.pasteToEditor).not.toHaveBeenCalled();

    if (confirm) {
      listMacOnce("[0] B");
      retry.resolve("[0] B");
      await nextTurn();
      expect(spawn.mock.calls[0][1]).toContain(":0");
      shutdown();
      child.emit("close", 0);
    } else retry.resolve(undefined);
    await finished;
    expect(execFile).toHaveBeenCalledTimes(confirm ? 3 : 2);
    expect(spawn).toHaveBeenCalledTimes(confirm ? 1 : 0);
    expect(registry.getProviderAuth).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(ui.pasteToEditor).not.toHaveBeenCalled();
  },
);

test("rechecks every macOS choice after an index moves, disappears, or becomes ambiguous", async () => {
  const { start, ui } = setup("darwin");
  listMacOnce("[0] A", "[1] B");
  listMacOnce("[2] A", "[1] B");
  listMacOnce("[1] B");
  listMacOnce("[1] B", "[1] C");
  ui.select
    .mockResolvedValueOnce("[0] A")
    .mockResolvedValueOnce("[2] A")
    .mockResolvedValueOnce("[1] B")
    .mockResolvedValueOnce(undefined);
  await start();
  expect(ui.select.mock.calls.map(([, options]) => options)).toEqual([
    ["[0] A", "[1] B"],
    ["[2] A", "[1] B"],
    ["[1] B"],
    ["[1] B", "[1] C"],
  ]);
  expect(execFile).toHaveBeenCalledTimes(4);
  expect(spawn).not.toHaveBeenCalled();
});

test("keeps the selected macOS input when only the list order changes", async () => {
  const { recording, ui, child } = setup("darwin");
  listMacOnce("[3] A", "[7] B");
  listMacOnce("[7] B", "[3] A");
  const { finished, overlay } = await recording();
  expect(ui.select).toHaveBeenCalledOnce();
  expect(execFile).toHaveBeenCalledTimes(2);
  expect(spawn.mock.calls[0][1]).toContain(":3");
  overlay.handleInput("\x1b");
  child.emit("close", 0);
  await finished;
});

test("lists only AVFoundation audio inputs and records by index, not by name or menu position", async () => {
  const { recording, start, ui, child, fetch } = setup("darwin");
  listMacOnce("[1] 麥克風", "[2] bad\x1b[31m", "[7] 麥克風", "AVFoundation video devices:", "[8] Camera");
  listMacOnce("[1] 麥克風", "[7] 麥克風");
  ui.select.mockImplementationOnce(async (_, options) => options[1]);
  const { finished, overlay } = await recording();
  expect(ui.select.mock.calls[0][1]).toEqual(["[1] 麥克風", "[7] 麥克風"]);
  expect(spawn.mock.calls[0][1]).toContain(":7");
  overlay.handleInput("\x1b");
  child.emit("close", 0);
  await finished;

  listMacOnce("[7] 麥克風");
  ui.select.mockResolvedValueOnce(undefined);
  await start();
  expect(ui.select).toHaveBeenCalledTimes(2);
  expect(spawn).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test.each(["menu", "recheck"])("does not cache a name duplicated only during the %s", async (phase) => {
  const { recording, ui, child, start } = setup("darwin");
  listMacOnce("[7] USB", ...(phase === "menu" ? ["[1] USB"] : []));
  listMacOnce("[7] USB", ...(phase === "recheck" ? ["[1] USB"] : []));
  const { finished, overlay } = await recording();
  expect(spawn.mock.calls[0][1]).toContain(":7");
  overlay.handleInput("\x03");
  child.emit("close", 0);
  await finished;
  listMacOnce("[7] USB");
  ui.select.mockResolvedValueOnce(undefined);
  await start();
  expect(ui.select).toHaveBeenCalledTimes(2);
  expect(spawn).toHaveBeenCalledOnce();
});

test.each([
  ["changed index", avDevices("[0] 麥克風 (USB)")],
  ["ambiguous index", avDevices("[1] 麥克風 (USB)", "[1] Other")],
  ["changed name", avDevices("[1] Other")],
  ["ambiguous name", avDevices("[1] 麥克風 (USB)", "[2] 麥克風 (USB)")],
])("asks again before using a cached macOS microphone: %s", async (_, list) => {
  const { recording, start, ui, child, fetch } = setup("darwin");
  const { finished, overlay } = await recording();
  overlay.handleInput("\x03");
  child.emit("close", 0);
  await finished;

  execFile.mockImplementationOnce((_, _args, _options, cb) => cb({ code: 251 }, "", list));
  ui.select.mockResolvedValueOnce(undefined);
  await start();
  expect(ui.select).toHaveBeenCalledTimes(2);
  expect(spawn).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test.each([
  ["missing executable", { code: "ENOENT" }, "", "PATH"],
  ["unsupported build", { code: 1 }, "Unknown input format: 'avfoundation'", "AVFoundation input support"],
  ["no microphone", { code: 251 }, avDevices(), "Sound > Input"],
  ["timeout", { killed: true, signal: "SIGTERM" }, avDevices("[0] Partial"), "list microphones"],
  ["truncation", { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }, avDevices("[0] Partial"), "list microphones"],
] as const)("rejects macOS discovery errors without exposing stderr: %s", async (_, error, list, hint) => {
  const { start, ui, fetch } = setup("darwin");
  execFile.mockImplementationOnce((_, _args, _options, cb) => cb(error, "", `${list}\nprivate`));
  await start();
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining(hint), "error");
  expect(ui.notify.mock.calls[0][0]).not.toContain("private");
  expect(ui.select).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.pasteToEditor).not.toHaveBeenCalled();
});

test("shutdown during macOS discovery discards even a late, valid device list", async () => {
  const { start, shutdown, ui, fetch } = setup("darwin");
  execFile.mockImplementationOnce(() => {});
  const finished = start();
  const [, , options, callback] = execFile.mock.calls[0];
  shutdown();
  expect(options.signal.aborted).toBe(true);
  callback({ code: 251 }, "", avDevices("[0] Late"));
  await finished;
  expect(ui.select).not.toHaveBeenCalled();
  expect(ui.notify).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test("shutdown during the macOS recheck discards a late match without caching it", async () => {
  const { start, sessionStart, shutdown, registry, ui, fetch } = setup("darwin");
  listMacOnce("[1] 麥克風 (USB)");
  execFile.mockImplementationOnce(() => {});
  const finished = start();
  await nextTurn();
  const [, , options, callback] = execFile.mock.calls[1];
  expect(options.signal).toBe(execFile.mock.calls[0][2].signal);
  shutdown();
  expect(options.signal.aborted).toBe(true);
  callback({ code: 251 }, "", avDevices("[1] 麥克風 (USB)"));
  await finished;
  sessionStart();
  ui.select.mockResolvedValueOnce(undefined);
  await start();
  expect(ui.select).toHaveBeenCalledTimes(2);
  expect(ui.notify).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
  expect(registry.getProviderAuth).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.pasteToEditor).not.toHaveBeenCalled();
});

test.each([
  ["empty list", { code: 251 }, avDevices(), "Sound > Input"],
  ["timeout", { killed: true, signal: "SIGTERM" }, avDevices("[1] USB"), "list microphones"],
  ["truncation", { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }, avDevices("[1] USB"), "list microphones"],
] as const)("does not record after a failed macOS recheck: %s", async (_, error, list, hint) => {
  const { start, ui, registry, fetch } = setup("darwin");
  listMacOnce("[1] USB");
  execFile.mockImplementationOnce((_, _args, _options, cb) => cb(error, "", list));
  await start();
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining(hint), "error");
  expect(ui.select).toHaveBeenCalledOnce();
  expect(spawn).not.toHaveBeenCalled();
  expect(registry.getProviderAuth).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.pasteToEditor).not.toHaveBeenCalled();
});

test("a macOS recorder that fails to open releases the input and clears the selection", async () => {
  vi.useFakeTimers();
  const { recording, start, child, ui, fetch } = setup("darwin");
  const { finished } = await recording(Buffer.alloc(0));
  vi.advanceTimersByTime(10_000);
  expect(child.stdin.read().toString()).toBe("q\n");
  vi.advanceTimersByTime(2000);
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  child.emit("close", null);
  await finished;
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("Privacy & Security > Microphone"), "error");
  ui.select.mockResolvedValueOnce(undefined);
  await start();
  expect(ui.select).toHaveBeenCalledTimes(2);
  expect(spawn).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.pasteToEditor).not.toHaveBeenCalled();
});

test.each(allPlatforms)("records only on demand and pastes one transcript on %s", async (platform) => {
  const { child, recording, start, ui, fetch } = setup(platform);
  expect(execFile).not.toHaveBeenCalled();
  const { finished, overlay } = await recording();
  await start();
  expect(spawn).toHaveBeenCalledOnce();
  const mac = platform === "darwin";
  expect(execFile).toHaveBeenCalledTimes(mac ? 2 : 1);
  const binary = mac ? "ffmpeg" : "ffmpeg.exe";
  expect(execFile.mock.calls[0].slice(0, 2)).toEqual([
    binary,
    mac
      ? ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""]
      : ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"],
  ]);
  const input = mac ? ["avfoundation", "-i", ":1"] : ["dshow", "-audio_buffer_size", "100", "-i", "audio=麥克風 (USB)"];
  expect(spawn.mock.calls[0].slice(0, 2)).toEqual([
    binary,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      ...input,
      "-ac",
      "1",
      "-ar",
      "24000",
      "-f",
      "s16le",
      "-flush_packets",
      "1",
      "pipe:1",
    ],
  ]);
  expect(ui.custom).toHaveBeenCalledWith(
    expect.any(Function),
    expect.objectContaining({ overlay: true, overlayOptions: expect.objectContaining({ width: 36 }) }),
  );
  expect(overlay.render(36)).toEqual([
    expect.stringContaining("● REC  0:01"),
    expect.stringMatching(/F8 \/ Enter Transcribe +Esc Cancel/),
  ]);
  for (let width = 0; width <= 36; width++) {
    const lines = overlay.render(width);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    if (width >= 16) expect(lines[1]).toMatch(/F8.*Esc Cancel/);
  }
  overlay.handleInput(f8);
  overlay.handleInput(f8);
  expect(overlay.render(36).join(" ")).toMatch(/Stopping….*Esc Cancel/);
  expect(child.stdin.read().toString()).toBe("q\n");
  expect(fetch).not.toHaveBeenCalled();
  child.emit("close", 0);
  await finished;
  expect(fetch).toHaveBeenCalledOnce();
  const [url, request] = fetch.mock.calls[0];
  expect(url).toBe(`${baseUrl}/transcribe`);
  expect(request).toMatchObject({
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${apiKey}`, "ChatGPT-Account-ID": "test-account" },
  });
  if (!(request?.body instanceof FormData)) throw new Error("Expected a multipart request");
  const file = request.body.get("file") as File;
  expect(file.type).toBe("audio/wav");
  const wav = Buffer.from(await file.arrayBuffer());
  expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
  expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
  expect(wav.readUInt16LE(22)).toBe(1);
  expect(wav.readUInt32LE(24)).toBe(24_000);
  expect(wav.readUInt16LE(34)).toBe(16);
  expect(wav.readUInt32LE(40)).toBe(48_000);
  expect(ui.pasteToEditor).toHaveBeenCalledExactlyOnceWith("修正 parseConfig");
});

test("records past two minutes and uploads the entire clip only on explicit stop", async () => {
  vi.useFakeTimers();
  const { child, recording, ui, fetch } = setup();
  const pcm = Buffer.alloc(121 * 48_000);
  const split = 120 * 48_000 + 1;
  pcm.writeInt16LE(0x1234, split - 1);
  const { finished, overlay } = await recording(pcm.subarray(0, split));
  expect(spawn.mock.calls[0][1]).not.toContain("-t");
  vi.advanceTimersByTime(121_000);
  expect(child.stdin.writableEnded).toBe(false);
  expect(child.kill).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  child.stdout.write(pcm.subarray(split));
  expect(overlay.render(36)[0]).toContain("● REC  2:01");
  overlay.handleInput(f8);
  child.emit("close", 0);
  await finished;
  expect(fetch).toHaveBeenCalledOnce();
  const form = fetch.mock.calls[0][1]?.body as FormData;
  const wav = Buffer.from(await (form.get("file") as File).arrayBuffer());
  expect(wav.readUInt32LE(40)).toBe(pcm.length);
  expect(wav.subarray(44).equals(pcm)).toBe(true);
  expect(ui.pasteToEditor).toHaveBeenCalledExactlyOnceWith("修正 parseConfig");
});

test("stops before a chunk can overflow the RIFF size, without encoding or sending a partial clip", async () => {
  const { child, recording, registry, ui, fetch } = setup();
  const { finished, overlay } = await recording();
  // Only the incoming length should be read. No 4 GiB allocation is needed.
  child.stdout.emit("data", { length: 2 ** 32 - 36 - 48_000 });
  expect(child.stdin.read().toString()).toBe("q\n");
  expect(overlay.render(36)[0]).toContain("Stopping…");
  child.stdin.emit("error", new Error("pipe closed during shutdown"));
  child.emit("close", 0);
  await finished;
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("WAV size limit"), "error");
  expect(registry.getProviderAuth).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test("stops offering transcription as soon as the recording pipe fails", async () => {
  const { child, recording, ui, fetch } = setup();
  const { finished, overlay } = await recording();
  child.stdout.emit("error", new Error("read failed"));
  expect(child.stdin.read().toString()).toBe("q\n");
  const status = overlay.render(36).join(" ");
  expect(status).toMatch(/Stopping….*Esc Cancel/);
  expect(status).not.toMatch(/REC|Transcribe/);
  overlay.handleInput(f8);
  expect(overlay.render(36).join(" ")).toBe(status);
  child.emit("close", 0);
  await finished;
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("Could not record"), "error");
  expect(fetch).not.toHaveBeenCalled();
});

test.each([false, true])("meters all samples in each refresh interval (split last sample: %s)", async (split) => {
  vi.useFakeTimers();
  const { child, recording } = setup();
  const { finished, overlay } = await recording(Buffer.alloc(0));
  const frame = Buffer.alloc(5760, 0x20);
  frame.writeInt16LE(0, frame.length - 2);
  for (let i = 0; i < 17; i++) {
    if (split) {
      child.stdout.write(frame.subarray(0, -2));
      child.stdout.write(frame.subarray(-2));
    } else child.stdout.write(frame);
    vi.advanceTimersByTime(120);
  }
  expect(overlay.render(36)[0]).toContain("▆".repeat(16));
  for (let i = 0; i < 16; i++) {
    child.stdout.write(Buffer.alloc(frame.length));
    vi.advanceTimersByTime(120);
  }
  expect(overlay.render(36)[0]).toContain("Silent");
  overlay.handleInput("\x1b");
  child.emit("close", 0);
  await finished;
});

test("an unfinished PCM sample never triggers an upload", async () => {
  const { child, recording, ui, fetch } = setup();
  const { finished, overlay } = await recording(Buffer.alloc(48_001, 1));
  overlay.handleInput(f8);
  child.emit("close", 0);
  await finished;
  expect(ui.notify).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test.each(platforms)("Escape cancels before login or upload on %s", async (platform) => {
  const { child, recording, registry, ui, fetch } = setup(platform);
  const { finished, overlay } = await recording();
  overlay.handleInput("\x1b");
  expect(child.stdin.writableEnded).toBe(true);
  child.emit("close", 0);
  await finished;
  expect(registry.getProviderAuth).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.pasteToEditor).not.toHaveBeenCalled();
});

test.each(allPlatforms)("prevents restart while closing and on F8 repeats on %s", async (platform) => {
  const { child, recording, ui, start, shutdown, unsubscribe, fetch } = setup(platform);
  const { finished, overlay } = await recording();
  const repeat = "\x1b[19;1:2~";
  overlay.handleInput(repeat);
  expect(child.stdin.writableEnded).toBe(false);
  overlay.handleInput("\x1b");
  await nextTurn();
  void start();
  expect(spawn).toHaveBeenCalledOnce();
  child.emit("close", 0);
  await finished;

  const input = ui.onTerminalInput.mock.calls[0][0];
  if (!input(repeat)?.consume) void start();
  expect(spawn).toHaveBeenCalledOnce();
  expect(input("\x1b[18;1:2~")?.consume).not.toBe(true);
  expect(input(f8)?.consume).not.toBe(true);
  const next = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  spawn.mockReturnValueOnce(next);
  const restarted = start();
  await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2));
  expect(execFile).toHaveBeenCalledTimes(platform === "darwin" ? 3 : 1);
  expect(ui.select).toHaveBeenCalledOnce();
  shutdown();
  next.emit("close", 0);
  await restarted;
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test.each([
  ["win32", "silent", Buffer.alloc(48_000)],
  ["win32", "too short", Buffer.alloc(100, 1)],
  ["darwin", "silent", Buffer.alloc(48_000)],
  ["darwin", "too short", Buffer.alloc(100, 1)],
] as const)("%s does not send a %s recording", async (platform, _, pcm) => {
  const { child, recording, ui, fetch } = setup(platform);
  const { finished, overlay } = await recording(pcm);
  overlay.handleInput(f8);
  child.emit("close", 0);
  await finished;
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledOnce();
});

test.each(platforms)("a recorder exit without an explicit stop never uploads audio on %s", async (platform) => {
  const { child, recording, fetch, ui } = setup(platform);
  const { finished } = await recording();
  child.emit("close", 0);
  await finished;
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("record"), "error");
});

test.each(platforms)("cancellation during OAuth resolution prevents a late upload on %s", async (platform) => {
  const { child, recording, registry, fetch } = setup(platform);
  const login = Promise.withResolvers<{ auth: { apiKey: string } }>();
  registry.getProviderAuth.mockReturnValue(login.promise);
  const { finished, overlay } = await recording();
  overlay.handleInput(f8);
  child.emit("close", 0);
  await vi.waitFor(() => expect(registry.getProviderAuth).toHaveBeenCalled());
  overlay.handleInput("\x1b");
  login.resolve({ auth: { apiKey } });
  await finished;
  await nextTurn();
  expect(fetch).not.toHaveBeenCalled();
});

test.each(platforms)("shutdown cancels the request and ignores a late transcript on %s", async (platform) => {
  const { child, recording, ui, fetch, shutdown } = setup(platform);
  const response = Promise.withResolvers<Response>();
  fetch.mockReturnValue(response.promise);
  const { finished, overlay } = await recording();
  overlay.handleInput("\r");
  child.emit("close", 0);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
  const status = overlay.render(36).join(" ");
  expect(status).toMatch(/Transcribing….*Esc Cancel/);
  expect(status).not.toContain("ChatGPT");
  shutdown();
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  response.resolve(Response.json({ text: "late" }));
  await finished;
  expect(ui.pasteToEditor).not.toHaveBeenCalled();
  expect(ui.notify).not.toHaveBeenCalled();
});

test.each(["rpc", "print", "json"])("does not open a microphone in %s mode", async (mode) => {
  const { ctx, start } = setup();
  ctx.mode = mode;
  await start();
  expect(execFile).not.toHaveBeenCalled();
});

test("rejects non-OAuth logins before opening the microphone", async () => {
  const { start, registry, ui } = setup();
  registry.isUsingOAuth = () => false;
  await start();
  expect(execFile).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("/login"), "error");
});

test("rejects a custom Codex destination before opening the microphone", async () => {
  const { start, registry, ui } = setup();
  registry.getProvider = () => ({ id: "openai-codex", auth: { oauth: {} }, baseUrl: "https://example.invalid" });
  await start();
  expect(execFile).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("standard ChatGPT"), "error");
});

test.each([403, 429, 200])("rejects errors or unsafe text without logging the response (%i)", async (status) => {
  const { child, recording, ui, fetch } = setup();
  fetch.mockResolvedValue(Response.json({ text: "private\x1b[201~\r" }, { status }));
  const { finished, overlay } = await recording();
  overlay.handleInput(f8);
  child.emit("close", 0);
  await finished;
  expect(fetch).toHaveBeenCalledOnce();
  expect(ui.pasteToEditor).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledWith(expect.not.stringContaining("private"), "error");
});
