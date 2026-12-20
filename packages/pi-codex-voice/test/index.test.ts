import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, expect, test, vi } from "vitest";
import codexVoice from "../src/index.js";

const { spawn, execFile } = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn, execFile }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const baseUrl = "https://chatgpt.com/backend-api";
const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "test-account" } };
const apiKey = `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
const f8 = "\x1b[19~";

function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ text: " 修正 parseConfig " }));
  vi.stubGlobal("fetch", fetch);
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
  });
  execFile.mockImplementation((_bin, _args, _options, cb) => {
    cb({ code: 1 }, "", '[dshow] "Camera" (video)\r\n[dshow] "麥克風 (USB)" (audio)\r\n');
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
    select: vi.fn(async (_title: string, options: string[]) => options[0]),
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
  expect(pi.registerCommand.mock.calls[0][0]).toBe("voice");
  const start = () => pi.registerShortcut.mock.calls[0][1].handler(ctx as unknown as ExtensionContext) as Promise<void>;
  const emit = (event: string) => pi.on.mock.calls.find(([name]) => name === event)?.[1]({}, ctx);
  emit("session_start");
  const shutdown = () => emit("session_shutdown");
  async function recording(pcm = Buffer.alloc(48_000, 1)) {
    const finished = start();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    child.stdout.write(pcm);
    return { finished, overlay };
  }
  return { ctx, registry, ui, child, fetch, recording, start, shutdown, unsubscribe };
}

test("records only on demand and pastes one transcript from a single WAV upload", async () => {
  const { child, recording, start, ui, fetch } = setup();
  expect(execFile).not.toHaveBeenCalled();
  const { finished, overlay } = await recording();
  await start();
  expect(spawn).toHaveBeenCalledOnce();
  expect(spawn.mock.calls[0][1]).toContain("audio=麥克風 (USB)");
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
  expect(wav.readUInt32LE(24)).toBe(24_000);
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

test("Escape closes the microphone without resolving credentials or sending audio", async () => {
  const { child, recording, registry, ui, fetch } = setup();
  const { finished, overlay } = await recording();
  overlay.handleInput("\x1b");
  expect(child.stdin.writableEnded).toBe(true);
  child.emit("close", 0);
  await finished;
  expect(registry.getProviderAuth).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.pasteToEditor).not.toHaveBeenCalled();
});

test("a cancelled recorder cannot restart while closing or from a later F8 repeat", async () => {
  const { child, recording, ui, start, shutdown, unsubscribe, fetch } = setup();
  const { finished, overlay } = await recording();
  const repeat = "\x1b[19;1:2~";
  overlay.handleInput(repeat);
  expect(child.stdin.writableEnded).toBe(false);
  overlay.handleInput("\x1b");
  await new Promise((resolve) => setImmediate(resolve));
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
  expect(spawn).toHaveBeenCalledTimes(2);
  shutdown();
  next.emit("close", 0);
  await restarted;
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test.each([
  ["silent", Buffer.alloc(48_000)],
  ["too short", Buffer.alloc(100, 1)],
] as const)("does not send a %s recording", async (_, pcm) => {
  const { child, recording, ui, fetch } = setup();
  const { finished, overlay } = await recording(pcm);
  overlay.handleInput(f8);
  child.emit("close", 0);
  await finished;
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledOnce();
});

test("a recorder exit without an explicit stop never uploads audio", async () => {
  const { child, recording, fetch, ui } = setup();
  const { finished } = await recording();
  child.emit("close", 0);
  await finished;
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("record"), "error");
});

test("cancellation during OAuth resolution prevents a late upload", async () => {
  const { child, recording, registry, fetch } = setup();
  const login = Promise.withResolvers<{ auth: { apiKey: string } }>();
  registry.getProviderAuth.mockReturnValue(login.promise);
  const { finished, overlay } = await recording();
  overlay.handleInput(f8);
  child.emit("close", 0);
  await vi.waitFor(() => expect(registry.getProviderAuth).toHaveBeenCalled());
  overlay.handleInput("\x1b");
  login.resolve({ auth: { apiKey } });
  await finished;
  await new Promise((resolve) => setImmediate(resolve));
  expect(fetch).not.toHaveBeenCalled();
});

test("shutdown cancels the request and ignores a late transcript", async () => {
  const { child, recording, ui, fetch, shutdown } = setup();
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
