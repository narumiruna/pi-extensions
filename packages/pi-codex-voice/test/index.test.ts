import childProcess, { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { type ExtensionAPI, type ExtensionContext, initTheme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, visibleWidth } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import codexVoice from "../src/index.js";
import { createSettingsStore, DEFAULT_SETTINGS, type VoiceSettings } from "../src/settings.js";
import { showVoiceSettings } from "../src/ui/settings-screen.js";

const { spawn, execFile } = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn,
  execFile,
}));
vi.mock("../src/settings.js", async (original) => ({
  ...(await original<typeof import("../src/settings.js")>()),
  createSettingsStore: vi.fn(),
}));
vi.mock("../src/ui/settings-screen.js", { spy: true });

beforeAll(() => initTheme("dark", false));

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

async function setup(platform: NodeJS.Platform = "win32", values: Partial<VoiceSettings> = {}) {
  const store = {
    load: vi.fn(async () => ({ settings: { ...DEFAULT_SETTINGS, ...values } })),
    save: vi.fn(async (_settings: VoiceSettings) => {}),
    flush: vi.fn(async () => {}),
  };
  vi.mocked(createSettingsStore).mockReturnValue(store);
  Object.defineProperty(process, "platform", { value: platform });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.json({ text: " Fix parseConfig’s output " }));
  vi.stubGlobal("fetch", fetch);
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
  });
  execFile.mockImplementation((_bin, _args, _options, cb) => {
    if (platform === "darwin") cb({ code: 251 }, "", avDevices("[1] Studio Mic™ (USB)"));
    else cb({ code: 1 }, "", '[dshow] "Camera" (video)\r\n[dshow] "Studio Mic™ (USB)" (audio)\r\n');
  });
  spawn.mockReturnValue(child);
  const registry = {
    getAvailable: vi.fn(() => [{ provider: "openai-codex", id: "gpt-6-luna", reasoning: false }]),
    streamSimple: vi.fn((_model: unknown, _context: unknown, _options: { signal: AbortSignal }) => ({
      result: async (): Promise<unknown> => ({
        stopReason: "stop",
        content: [{ type: "text", text: "Codex Voice for Pi" }],
      }),
    })),
    getAll: () => [{ provider: "openai-codex", baseUrl }],
    getProvider: () => ({ id: "openai-codex", auth: { oauth: {} }, baseUrl }),
    isUsingOAuth: () => true,
    getProviderAuthStatus: () => ({ configured: true }),
    getProviderAuth: vi.fn(async () => ({ auth: { apiKey } })),
  };
  let overlay: { handleInput(data: string): void; render(width: number): string[]; dispose(): void };
  const tui = createTuiHarness();
  const unsubscribe = vi.fn();
  const ui = {
    confirm: vi.fn(async () => true),
    onTerminalInput: vi.fn<ExtensionContext["ui"]["onTerminalInput"]>(() => unsubscribe),
    notify: vi.fn(),
    pasteToEditor: vi.fn(),
    select: vi.fn(async (_title: string, options: string[]): Promise<string | undefined> => options[0]),
    custom: vi.fn((factory, options) => {
      if (!options?.overlay) return tui.custom(factory, options);
      return new Promise((resolve) => {
        const plain = (_color: string, s: string) => s;
        overlay = factory({ requestRender() {} }, { fg: plain, bg: plain }, {}, (result: unknown) => {
          overlay.dispose();
          resolve(result);
        });
      });
    }),
  };
  const sessionManager = {
    getBranch: vi.fn(() => [
      { type: "message", message: { role: "user", content: "Pi extension" } },
      { type: "message", message: { role: "toolResult", content: "private" } },
    ]),
  };
  const ctx = {
    ui,
    modelRegistry: registry,
    mode: "tui",
    hasUI: true,
    scopedModels: [],
    sessionManager,
    cwd: "/private/pi-extensions",
  };
  const pi = {
    registerShortcut: vi.fn(),
    registerCommand: vi.fn(),
    on: vi.fn(),
    getSettings: () => ({ externalEditor: "test-editor" }),
  };
  codexVoice(pi as unknown as ExtensionAPI);
  expect(pi.registerShortcut.mock.calls[0][0]).toBe("f8");
  expect(pi.registerCommand.mock.calls.map(([name]) => name)).toEqual(["codex-voice"]);
  const start = () => pi.registerShortcut.mock.calls[0][1].handler(ctx as unknown as ExtensionContext) as Promise<void>;
  const command = (args = "") => pi.registerCommand.mock.calls[0][1].handler(args, ctx) as Promise<void>;
  const emit = (event: string, reason?: string) =>
    pi.on.mock.calls.find(([name]) => name === event)?.[1]({ reason }, ctx);
  const sessionStart = () => emit("session_start");
  await sessionStart();
  const complete = (prefix: string) => pi.registerCommand.mock.calls[0][1].getArgumentCompletions(prefix);
  const shutdown = (reason = "quit") => emit("session_shutdown", reason);
  async function recording(pcm = Buffer.alloc(48_000, 1), begin = start) {
    const finished = begin();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    child.stdout.write(pcm);
    return { finished, overlay };
  }
  return {
    ctx,
    registry,
    ui,
    tui,
    child,
    fetch,
    recording,
    start,
    command,
    sessionStart,
    shutdown,
    unsubscribe,
    store,
    complete,
  };
}

test("/codex-voice completes only settings and rejects unknown or trailing input", async () => {
  const { command, complete, ui } = await setup();
  expect(complete("set")).toEqual([{ value: "settings", label: "settings" }]);
  expect(complete("other")).toBeNull();
  await command("start");
  await command("settings extra");
  expect(ui.notify).toHaveBeenCalledTimes(2);
  expect(ui.notify).toHaveBeenCalledWith("Use /codex-voice or /codex-voice settings.", "warning");
  expect(showVoiceSettings).not.toHaveBeenCalled();
  expect(execFile).not.toHaveBeenCalled();
});

test("/codex-voice shows two actions without login, device discovery or reading the conversation", async () => {
  const { command, start, tui, registry, ctx, ui, fetch } = await setup();
  registry.isUsingOAuth = vi.fn(() => false);
  const finished = command();
  await tui.waitForOpen();
  for (const [width, rows] of [
    [110, 32],
    [50, 16],
  ]) {
    const frame = tui.resize({ width, rows });
    expect(frame.every((line) => visibleWidth(line) <= width)).toBe(true);
    const text = frame.join("\n");
    expect(text).toContain("Codex Voice");
    expect(text).toContain("Post-processing: Off");
    expect(text).toContain(`Model: ${DEFAULT_SETTINGS.model}`);
    expect(text).toMatch(/→ Start Recording\s+F8 in editor\s+Settings/);
    expect(text).not.toMatch(/Status|Help/);
  }
  await start();
  await command("settings");
  expect(showVoiceSettings).not.toHaveBeenCalled();
  tui.press("tui.select.cancel");
  await finished;
  expect(registry.isUsingOAuth).not.toHaveBeenCalled();
  expect(registry.getAvailable).not.toHaveBeenCalled();
  expect(ctx.sessionManager.getBranch).not.toHaveBeenCalled();
  expect(execFile).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.notify).not.toHaveBeenCalled();
  expect(ui.pasteToEditor).not.toHaveBeenCalled();
});

test("Esc returns to the refreshed menu from Settings and to the editor from /codex-voice settings", async () => {
  const { command, tui, registry, store, ui } = await setup();
  registry.isUsingOAuth = () => false;
  const menu = command();
  await tui.waitForOpen();
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  await tui.waitForOpen();
  expect(tui.render().join("\n")).toContain("esc back");
  tui.press("tui.select.confirm");
  await tui.waitForOpen();
  expect(store.save).toHaveBeenCalledExactlyOnceWith({ ...DEFAULT_SETTINGS, enabled: true });
  tui.press("tui.select.cancel");
  await tui.waitForOpen();
  expect(tui.render().join("\n")).toMatch(/Post-processing: On[\s\S]*→ Settings/);
  tui.press("tui.select.cancel");
  await menu;
  const direct = command("settings");
  await tui.waitForOpen();
  expect(tui.render().join("\n")).toMatch(/Codex Voice Settings[\s\S]*→ Post-processing\s+On[\s\S]*esc\/ctrl\+c close/);
  tui.press("tui.select.cancel");
  await direct;
  expect(tui.isOpen).toBe(false);
  expect(execFile).not.toHaveBeenCalled();
  expect(ui.notify).not.toHaveBeenCalled();
});

test.each(["", "settings"])("/codex-voice %s opens one Kit prompt and discards it on shutdown", async (args) => {
  const { command, tui, store, shutdown, ui } = await setup("win32", { prompt: "First\nSecond" });
  const running = command(args);
  await tui.waitForOpen();
  if (!args) {
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForOpen();
  }
  tui.press("tui.select.up");
  tui.press("tui.select.confirm");
  await tui.waitForOpen();
  expect(tui.render().join("\n")).toMatch(/Post-processing prompt[\s\S]*First[\s\S]*Second[\s\S]*external editor/);
  expect(vi.mocked(showVoiceSettings).mock.calls.at(-1)?.[5]).toBe("test-editor");
  tui.type("draft");
  await shutdown();
  await running;
  tui.send("\r");
  expect(tui.openCount).toBe(args ? 2 : 3);
  expect(store.save).not.toHaveBeenCalled();
  expect(ui.notify).not.toHaveBeenCalled();
});

test.for([
  { code: 0, end: "replacement" },
  { code: 1, end: "replacement" },
  { code: 0, end: "quit" },
  { code: 0, end: "reload" },
])("a late external editor exit ($code) cannot save or reopen settings after $end", async ({ code, end }, t) => {
  const { command, ui, store, sessionStart, shutdown } = await setup(hostPlatform);
  const keybindings = new KeybindingsManager({
    ...TUI_KEYBINDINGS,
    "app.editor.external": { defaultKeys: "ctrl+g" },
  });
  const tui = createTuiHarness({ keybindings });
  const start = vi.fn();
  ui.custom.mockImplementation((factory, options) =>
    tui.custom((host, ...args) => factory(Object.assign(host, { stop: vi.fn(), start }), ...args), options),
  );
  const editor = new ChildProcess();
  const killed = vi.spyOn(editor, "kill").mockReturnValue(true);
  const launched = vi.spyOn(childProcess, "spawn").mockReturnValue(editor);
  t.onTestFinished(() => {
    launched.mockRestore();
  });
  const running = command("settings");
  await tui.waitForOpen();
  tui.press("tui.select.up");
  tui.send("\r");
  await tui.waitForOpen();
  tui.send("\x07");
  await vi.waitFor(() =>
    expect(launched).toHaveBeenCalledWith("test-editor", [expect.any(String)], expect.any(Object)),
  );
  const closing = end === "replacement" ? sessionStart() : shutdown(end);
  expect(killed).toHaveBeenCalledWith("SIGTERM");
  expect(start).not.toHaveBeenCalled();
  editor.emit("close", code, null);
  await closing;
  expect(start).toHaveBeenCalledTimes(end === "reload" ? 1 : 0);
  await running;
  expect(start).toHaveBeenCalledTimes(end === "reload" ? 1 : 0);
  expect(tui.openCount).toBe(2);
  expect(store.save).not.toHaveBeenCalled();
  expect(ui.notify).not.toHaveBeenCalled();
});

test.each(["Ctrl+C", "disposal", "shutdown"])("%s in Settings does not reopen the menu", async (exit) => {
  const { command, tui, shutdown, ui } = await setup();
  const finished = command();
  await tui.waitForOpen();
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  await tui.waitForOpen();
  if (exit === "shutdown") await shutdown();
  else if (exit === "disposal") tui.dispose();
  else tui.press("ctrl+c");
  await finished;
  expect(tui.isOpen).toBe(false);
  expect(tui.openCount).toBe(2);
  expect(execFile).not.toHaveBeenCalled();
  expect(ui.notify).not.toHaveBeenCalled();
});

test("shutdown while confirming Start Recording cannot start the microphone in a replacement session", async () => {
  const { command, tui, shutdown, sessionStart, ui } = await setup();
  const finished = command();
  await tui.waitForOpen();
  tui.press("tui.select.confirm");
  await shutdown();
  await sessionStart();
  await finished;
  expect(execFile).not.toHaveBeenCalled();
  expect(ui.notify).not.toHaveBeenCalled();
});

test("Start Recording records once and does not read conversation or select a side model by default", async () => {
  const { command, recording, tui, ui, registry, ctx, child, fetch } = await setup();
  const pending = recording(undefined, command);
  await tui.waitForOpen();
  tui.press("tui.select.confirm");
  const { finished, overlay } = await pending;
  expect(tui.isOpen).toBe(false);
  await command("settings");
  expect(showVoiceSettings).not.toHaveBeenCalled();
  overlay.handleInput(f8);
  child.emit("close", 0);
  await finished;
  expect(ctx.sessionManager.getBranch).not.toHaveBeenCalled();
  expect(registry.getAvailable).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
  expect(ui.pasteToEditor).toHaveBeenCalledExactlyOnceWith("Fix parseConfig’s output");
});

test("settings do not use the microphone or require login and apply to the next recording", async () => {
  const { command, start, store, registry, recording, fetch, child, ui, ctx } = await setup();
  const configured = { ...DEFAULT_SETTINGS, enabled: true, prompt: "Preserve Pi names" };
  registry.isUsingOAuth = () => false;
  vi.mocked(showVoiceSettings).mockImplementationOnce(async (_ctx, initial, save) => {
    expect(initial).toEqual(DEFAULT_SETTINGS);
    await start();
    await save(configured);
  });
  await command("settings");
  expect(store.save).toHaveBeenCalledExactlyOnceWith(configured);
  expect(execFile).not.toHaveBeenCalled();
  expect(ui.notify).not.toHaveBeenCalled();
  registry.isUsingOAuth = () => true;
  fetch.mockResolvedValueOnce(Response.json({ text: "Codex Voice for Py" }));
  const { finished, overlay } = await recording();
  expect(ctx.sessionManager.getBranch).not.toHaveBeenCalled();
  overlay.handleInput(f8);
  child.emit("close", 0);
  await finished;
  expect(registry.streamSimple).toHaveBeenCalledOnce();
  const [, request] = registry.streamSimple.mock.calls[0];
  expect(request).toMatchObject({ systemPrompt: expect.stringContaining(configured.prompt) });
  const payload = JSON.stringify(request);
  expect(payload).toContain("Codex Voice for Py");
  expect(payload).toContain("pi-extensions");
  expect(payload).toContain("Pi extension");
  expect(payload).not.toContain("private");
  expect(payload).not.toContain(apiKey);
  expect(ui.pasteToEditor).toHaveBeenCalledExactlyOnceWith("Codex Voice for Pi");
  expect(ui.notify).not.toHaveBeenCalled();
});

test("shutdown waits for an accepted save and rejects late changes from the previous settings screen", async () => {
  const { command, shutdown, store, sessionStart, ui } = await setup();
  const write = Promise.withResolvers<void>();
  store.save.mockReturnValueOnce(write.promise);
  store.flush.mockReturnValueOnce(write.promise);
  const opened = Promise.withResolvers<void>();
  vi.mocked(showVoiceSettings).mockImplementationOnce(async (_ctx, initial, save, signal) => {
    const pending = save({ ...initial, enabled: true });
    opened.resolve();
    await pending;
    expect(signal.aborted).toBe(true);
    await expect(save(initial)).rejects.toThrow();
  });
  const finished = command("settings");
  await opened.promise;
  const closed = vi.fn();
  const closing = shutdown().then(closed);
  await nextTurn();
  expect(closed).not.toHaveBeenCalled();
  write.resolve();
  await Promise.all([closing, finished]);
  await sessionStart();
  expect(store.load).toHaveBeenCalledTimes(2);
  expect(store.save).toHaveBeenCalledOnce();
  expect(ui.notify).not.toHaveBeenCalled();
});

test.each([false, true])(
  "/codex-voice rechecks a replaced macOS input before recording (confirm replacement: %s)",
  async (confirm) => {
    const { command, tui, ui, registry, fetch, child, shutdown } = await setup("darwin");
    const first = Promise.withResolvers<string>();
    const retry = Promise.withResolvers<string | undefined>();
    ui.select.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
    listMacOnce("[0] A");
    const finished = command();
    await tui.waitForOpen();
    tui.press("tui.select.confirm");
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
  const { start, ui } = await setup("darwin");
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
  const { recording, ui, child } = await setup("darwin");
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
  const { recording, start, ui, child, fetch } = await setup("darwin");
  listMacOnce("[1] Studio Mic™", "[2] bad\x1b[31m", "[7] Studio Mic™", "AVFoundation video devices:", "[8] Camera");
  listMacOnce("[1] Studio Mic™", "[7] Studio Mic™");
  ui.select.mockImplementationOnce(async (_, options) => options[1]);
  const { finished, overlay } = await recording();
  expect(ui.select.mock.calls[0][1]).toEqual(["[1] Studio Mic™", "[7] Studio Mic™"]);
  expect(spawn.mock.calls[0][1]).toContain(":7");
  overlay.handleInput("\x1b");
  child.emit("close", 0);
  await finished;

  listMacOnce("[7] Studio Mic™");
  ui.select.mockResolvedValueOnce(undefined);
  await start();
  expect(ui.select).toHaveBeenCalledTimes(2);
  expect(spawn).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test.each(["menu", "recheck"])("does not cache a name duplicated only during the %s", async (phase) => {
  const { recording, ui, child, start } = await setup("darwin");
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
  ["changed index", avDevices("[0] Studio Mic™ (USB)")],
  ["ambiguous index", avDevices("[1] Studio Mic™ (USB)", "[1] Other")],
  ["changed name", avDevices("[1] Other")],
  ["ambiguous name", avDevices("[1] Studio Mic™ (USB)", "[2] Studio Mic™ (USB)")],
])("asks again before using a cached macOS microphone: %s", async (_, list) => {
  const { recording, start, ui, child, fetch } = await setup("darwin");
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
  const { start, ui, fetch } = await setup("darwin");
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
  const { start, shutdown, ui, fetch } = await setup("darwin");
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
  const { start, sessionStart, shutdown, registry, ui, fetch } = await setup("darwin");
  listMacOnce("[1] Studio Mic™ (USB)");
  execFile.mockImplementationOnce(() => {});
  const finished = start();
  await nextTurn();
  const [, , options, callback] = execFile.mock.calls[1];
  expect(options.signal).toBe(execFile.mock.calls[0][2].signal);
  shutdown();
  expect(options.signal.aborted).toBe(true);
  callback({ code: 251 }, "", avDevices("[1] Studio Mic™ (USB)"));
  await finished;
  await sessionStart();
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
  const { start, ui, registry, fetch } = await setup("darwin");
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
  const { recording, start, child, ui, fetch } = await setup("darwin");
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
  const { child, recording, start, ui, fetch } = await setup(platform);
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
  const input = mac
    ? ["avfoundation", "-i", ":1"]
    : ["dshow", "-audio_buffer_size", "100", "-i", "audio=Studio Mic™ (USB)"];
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
  expect(ui.pasteToEditor).toHaveBeenCalledExactlyOnceWith("Fix parseConfig’s output");
});

test("records past two minutes and uploads the entire clip only on explicit stop", async () => {
  vi.useFakeTimers();
  const { child, recording, ui, fetch } = await setup();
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
  expect(ui.pasteToEditor).toHaveBeenCalledExactlyOnceWith("Fix parseConfig’s output");
});

test("stops before a chunk can overflow the RIFF size, without encoding or sending a partial clip", async () => {
  const { child, recording, registry, ui, fetch } = await setup();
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
  const { child, recording, ui, fetch } = await setup();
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
  const { child, recording } = await setup();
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
  const { child, recording, ui, fetch } = await setup();
  const { finished, overlay } = await recording(Buffer.alloc(48_001, 1));
  overlay.handleInput(f8);
  child.emit("close", 0);
  await finished;
  expect(ui.notify).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

test.each(platforms)("Escape cancels before login or upload on %s", async (platform) => {
  const { child, recording, registry, ui, fetch } = await setup(platform);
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
  const { child, recording, ui, start, shutdown, unsubscribe, fetch } = await setup(platform);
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
  const { child, recording, ui, fetch } = await setup(platform);
  const { finished, overlay } = await recording(pcm);
  overlay.handleInput(f8);
  child.emit("close", 0);
  await finished;
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledOnce();
});

test.each(platforms)("a recorder exit without an explicit stop never uploads audio on %s", async (platform) => {
  const { child, recording, fetch, ui } = await setup(platform);
  const { finished } = await recording();
  child.emit("close", 0);
  await finished;
  expect(fetch).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("record"), "error");
});

test.each(platforms)("cancellation during OAuth resolution prevents a late upload on %s", async (platform) => {
  const { child, recording, registry, fetch } = await setup(platform);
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
  const { child, recording, ui, fetch, shutdown } = await setup(platform);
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

test.each(["rpc", "print", "json"])("does not open a microphone, menu or settings screen in %s mode", async (mode) => {
  const { ctx, start, command, ui } = await setup();
  ctx.mode = mode;
  ctx.hasUI = mode === "rpc";
  await start();
  await command();
  await command("settings");
  expect(execFile).not.toHaveBeenCalled();
  expect(ui.custom).not.toHaveBeenCalled();
  expect(showVoiceSettings).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledTimes(mode === "rpc" ? 3 : 0);
});

test.each(["unavailable", "empty", "truncated", "control characters", "provider error"])(
  "inserts only the original transcript on post-processing failure: %s",
  async (failure) => {
    const { recording, child, registry, ui } = await setup("win32", { enabled: true });
    if (failure === "unavailable") registry.getAvailable.mockReturnValue([]);
    registry.streamSimple.mockReturnValue({
      result: async () => {
        if (failure === "provider error") throw new Error("private response");
        return {
          stopReason: failure === "truncated" ? "length" : "stop",
          content: [{ type: "text", text: failure === "empty" ? " " : "private\x1b[201~" }],
        };
      },
    });
    const { finished, overlay } = await recording();
    overlay.handleInput(f8);
    child.emit("close", 0);
    await finished;
    expect(ui.pasteToEditor).toHaveBeenCalledExactlyOnceWith("Fix parseConfig’s output");
    expect(ui.notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("original transcript"), "warning");
    expect(ui.notify.mock.calls[0][0]).not.toContain("private");
  },
);

test("a failed fallback notification cannot cause a second insertion or a second error", async () => {
  const { recording, child, registry, ui } = await setup("win32", { enabled: true });
  registry.getAvailable.mockReturnValue([]);
  ui.notify.mockImplementation(() => {
    throw new Error("UI unavailable");
  });
  const { finished, overlay } = await recording();
  overlay.handleInput(f8);
  child.emit("close", 0);
  await finished;
  expect(ui.pasteToEditor).toHaveBeenCalledExactlyOnceWith("Fix parseConfig’s output");
  expect(ui.notify).toHaveBeenCalledOnce();
});

test("transcription timeout aborts upload and skips post-processing, even after a late response", async () => {
  vi.useFakeTimers();
  const { recording, child, registry, ui, fetch } = await setup("win32", { enabled: true });
  const upload = Promise.withResolvers<Response>();
  fetch.mockReturnValueOnce(upload.promise);
  const { finished, overlay } = await recording();
  overlay.handleInput(f8);
  child.emit("close", 0);
  await nextTurn();
  await vi.advanceTimersByTimeAsync(30_000);
  await finished;
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  upload.resolve(Response.json({ text: "late" }));
  await nextTurn();
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("Transcription timed out"), "error");
  expect(ui.pasteToEditor).not.toHaveBeenCalled();
  expect(registry.streamSimple).not.toHaveBeenCalled();
});

test.each(["timeout", "Esc", "Ctrl+C", "disposal", "session replacement"])(
  "settles post-processing on %s even when the provider ignores abort",
  async (action) => {
    vi.useFakeTimers();
    const { recording, ctx, child, ui, registry, fetch, shutdown, sessionStart } = await setup("win32", {
      enabled: true,
      context: "none",
    });
    const upload = Promise.withResolvers<Response>();
    fetch.mockReturnValueOnce(upload.promise);
    const generation = Promise.withResolvers<unknown>();
    registry.streamSimple.mockReturnValueOnce({ result: () => generation.promise });
    const { finished, overlay } = await recording();
    overlay.handleInput(f8);
    child.emit("close", 0);
    await nextTurn();
    expect(overlay.render(36)[0]).toContain("Transcribing…");
    await vi.advanceTimersByTimeAsync(29_000);
    upload.resolve(Response.json({ text: "original" }));
    await nextTurn();
    expect(overlay.render(36)[0]).toContain("Post-processing…");
    expect(ctx.sessionManager.getBranch).not.toHaveBeenCalled();
    const { signal } = registry.streamSimple.mock.calls[0][2];
    await vi.advanceTimersByTimeAsync(4_999);
    expect(signal.aborted).toBe(false);
    expect(ui.pasteToEditor).not.toHaveBeenCalled();
    if (action === "timeout") await vi.advanceTimersByTimeAsync(1);
    else if (action === "session replacement") {
      await shutdown();
      await sessionStart();
    } else if (action === "disposal") overlay.dispose();
    else overlay.handleInput(action === "Esc" ? "\x1b" : "\x03");
    await finished;
    expect(signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    generation.resolve({ stopReason: "stop", content: [{ type: "text", text: "late" }] });
    await nextTurn();
    if (action === "timeout") {
      expect(ui.pasteToEditor).toHaveBeenCalledExactlyOnceWith("original");
      expect(ui.notify).toHaveBeenCalledOnce();
    } else {
      expect(ui.pasteToEditor).not.toHaveBeenCalled();
      expect(ui.notify).not.toHaveBeenCalled();
    }
  },
);

test("rejects non-OAuth logins before opening the microphone", async () => {
  const { start, registry, ui } = await setup();
  registry.isUsingOAuth = () => false;
  await start();
  expect(execFile).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("/login"), "error");
});

test("rejects a custom Codex destination before opening the microphone", async () => {
  const { start, registry, ui } = await setup();
  registry.getProvider = () => ({ id: "openai-codex", auth: { oauth: {} }, baseUrl: "https://example.invalid" });
  await start();
  expect(execFile).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("standard ChatGPT"), "error");
});

test.each([403, 429, 200])("rejects errors or unsafe text without logging the response (%i)", async (status) => {
  const { child, recording, ui, fetch } = await setup();
  fetch.mockResolvedValue(Response.json({ text: "private\x1b[201~\r" }, { status }));
  const { finished, overlay } = await recording();
  overlay.handleInput(f8);
  child.emit("close", 0);
  await finished;
  expect(fetch).toHaveBeenCalledOnce();
  expect(ui.pasteToEditor).not.toHaveBeenCalled();
  expect(ui.notify).toHaveBeenCalledWith(expect.not.stringContaining("private"), "error");
});
