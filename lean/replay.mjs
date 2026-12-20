// Run with Node 26. No hardware, network, login, or Pi settings are needed.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { mock } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const home = fileURLToPath(new URL("./.lake/isolated", import.meta.url));
process.env.HOME = home;
process.env.PI_CODING_AGENT_DIR = `${home}/agent`;
process.env.PATH = "";
const piDist = new URL("../node_modules/@earendil-works/pi-coding-agent/dist/", import.meta.url);
const interactive = new URL("modes/interactive/", piDist);
const { InteractiveMode } = await import(new URL("interactive-mode.js", interactive));
const { CustomEditor } = await import(new URL("components/custom-editor.js", interactive));
const { getEditorTheme, initTheme } = await import(new URL("theme/theme.js", interactive));
const { KeybindingsManager } = await import(new URL("core/keybindings.js", piDist));
const { TuiMainScreen, matchesKey, isKeyRepeat } = await import("@earendil-works/pi-tui");
initTheme("dark");

const packaged = new URL("../packages/pi-codex-voice/src/", import.meta.url);
const fixed = existsSync(packaged);
const source = fixed ? packaged : new URL("../.pi/extensions/codex-voice/", import.meta.url);
// Do not feed the long clip to an unknown implementation that might copy 4 GiB.
function matchesManifest(name) {
  const manifest = readFileSync(new URL(name, import.meta.url), "utf8");
  return manifest
    .trim()
    .split("\n")
    .every((line) => {
      const [hash, path] = line.split("  ");
      const bytes = readFileSync(new URL(`../${path}`, import.meta.url));
      return createHash("sha256").update(bytes).digest("hex") === hash;
    });
}
assert.ok(
  matchesManifest(fixed ? "fixed.sha256" : "sources.sha256"),
  "Unknown sources; refusing the large-clip replay",
);
console.log(fixed ? "Checking fixes" : "Replaying the original findings");
const hook = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(source.href) && name.startsWith("./") && name.endsWith(".js")) {
      return next(name.replace(/\.js$/, ".ts"), context);
    }
    return next(name, context);
  },
});
const { default: codexVoice } = await import(new URL("index.ts", source));
hook.deregister();

const f8 = "\x1b[19;1:1~";
const repeat = "\x1b[19;1:2~";
const esc = "\x1b";
const baseUrl = "https://chatgpt.com/backend-api";
const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
const apiKey = `mock.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.mock`;
const registry = {
  getAll: () => [{ provider: "openai-codex", baseUrl }],
  getProvider: () => ({ id: "openai-codex", auth: { oauth: {} }, baseUrl }),
  isUsingOAuth: () => true,
  getProviderAuthStatus: () => ({ configured: true }),
  getProviderAuth: async () => ({ auth: { apiKey } }),
};

async function replay(run) {
  const children = [];
  const uploads = [];
  const notifications = [];
  const choices = [];
  const results = [];
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  mock.method(childProcess, "execFile", (name, _args, _options, callback) => {
    assert.equal(name, "ffmpeg.exe");
    callback({ code: 1 }, "", '[dshow] "Test Mic" (audio)\r\n');
  });
  mock.method(childProcess, "spawn", (name, args) => {
    assert.equal(name, "ffmpeg.exe");
    assert.ok(args.includes("audio=Test Mic"));
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      kill() {
        assert.fail("unexpected kill");
      },
    });
    children.push(child);
    return child;
  });
  syncBuiltinESMExports();
  mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, `${baseUrl}/transcribe`);
    uploads.push(request.body.get("file"));
    return Response.json({ text: "test" });
  });
  try {
    // Real Pi input routing, editor, overlay lifetime and shortcuts; no terminal I/O.
    const ui = new TuiMainScreen({ columns: 90, rows: 25 });
    ui.stopped = true; // Render only on explicit observation, not to the terminal.
    const keybindings = new KeybindingsManager();
    const editor = new CustomEditor(ui, getEditorTheme(), keybindings);
    ui.addChild(editor);
    ui.setFocus(editor);
    const mode = Object.assign(Object.create(InteractiveMode.prototype), {
      ui,
      keybindings,
      editor,
      defaultEditor: editor,
      extensionOverlays: new Map(),
      extensionTerminalInputSubscriptions: new Set(),
      runtimeHost: { session: { agent: {}, sessionManager: { getCwd: () => home } } },
      showExtensionSelector: async (_, options) => {
        choices.push(options[0]);
        return options[0];
      },
      showExtensionNotify: (message) => notifications.push(message),
      async showExtensionCustom(...args) {
        const value = await InteractiveMode.prototype.showExtensionCustom.apply(this, args);
        results.push(value);
        return value;
      },
      showError: (message) => assert.fail(message),
    });
    const shortcuts = new Map();
    const hooks = new Map();
    codexVoice({
      registerShortcut: (id, shortcut) => shortcuts.set(id, shortcut),
      registerCommand() {},
      on: (event, handler) => hooks.set(event, handler),
    });
    mode.setupExtensionShortcuts({ getShortcuts: () => shortcuts, getModelRegistry: () => registry });
    const ctx = { mode: "tui", ui: mode.createExtensionUIContext() };
    await hooks.get("session_start")?.({}, ctx);
    const keys = [];
    const input = (data) => {
      keys.push(data);
      ui.handleTerminalInput(data);
    };
    input(f8);
    await flush();
    assert.equal(children.length, 1);
    const screen = () =>
      stripVTControlCharacters(ui.getFocusedComponent().render(36).join(" ")).replace(/\s+/g, " ").trim();
    await run({
      children,
      uploads,
      notifications,
      choices,
      results,
      keys,
      input,
      screen,
      editorFocused: () => ui.getFocusedComponent() === editor,
      tick: (ms) => mock.timers.tick(ms),
    });
    await flush();
    assert.equal(ui.getFocusedComponent(), editor);
    assert.equal(editor.getText(), uploads.length ? "test" : "");
    await hooks.get("session_shutdown")({}, ctx);
    assert.equal(mode.extensionTerminalInputSubscriptions.size, 0);
  } finally {
    mock.reset();
    syncBuiltinESMExports();
  }
}

await replay(async ({ children, choices, tick, input, uploads, notifications, screen, keys, editorFocused }) => {
  assert.ok(isKeyRepeat(repeat) && matchesKey(repeat, "f8"));
  const first = children[0];
  tick(600);
  first.stdout.write(Buffer.alloc(28_800, 1));
  input(repeat);
  assert.equal(first.stdin.writableEnded, false);
  assert.match(screen(), /REC/);
  tick(10);
  input(esc);
  await flush();
  assert.equal(first.stdin.read().toString(), "q\n");
  assert.ok(editorFocused());
  tick(30);
  input(repeat);
  await flush();
  assert.deepEqual(choices, ["Test Mic"]);
  assert.equal(first.listenerCount("close"), 1);
  assert.deepEqual(keys, [f8, repeat, esc, repeat]);
  assert.equal(children.length, fixed ? 1 : 2);
  if (fixed) {
    assert.ok(editorFocused());
    first.emit("close", 0);
    await flush();
    input(repeat);
    await flush();
    assert.equal(children.length, 1);
    console.log("repeat: one spawn before and after the cancelled child closed");
    input(f8);
    await flush();
    assert.equal(children.length, 2);
  }
  const second = children[1];
  second.stdout.write(Buffer.alloc(4800, 1));
  assert.match(screen(), /REC/);
  console.log("repeat:", { keys, choices: choices.length, spawns: children.length, screen: screen() });
  if (!fixed) first.emit("close", 0);
  input(esc);
  second.emit("close", 0);
  await flush();
  assert.equal(uploads.length, 0);
  assert.deepEqual(notifications, []);
});

await replay(async ({ children: [child], tick, screen, input, uploads, notifications }) => {
  tick(1000);
  child.stdout.write(Buffer.alloc(48_000, 1));
  child.stdout.destroy(new Error("simulated pipe read error"));
  await flush();
  assert.equal(child.stdin.read().toString(), "q\n");
  tick(120);
  const view = screen();
  assert.match(view, fixed ? /Stopping.*Esc Cancel/ : /REC 0:01.*Transcribe/);
  if (fixed) assert.doesNotMatch(view, /REC|Transcribe/);
  input(f8);
  assert.match(screen(), /Stopping/);
  child.emit("close", 0);
  await flush();
  assert.equal(uploads.length, 0);
  assert.match(notifications[0], /Could not record/);
  console.log("pipe failure:", { viewAfterQuit: view, uploads: uploads.length, notifications });
});

await replay(async ({ children: [child], tick, input, screen, results, notifications, uploads }) => {
  // Feed 2,147,483,630 samples using the same immutable input storage.
  const chunk = Buffer.alloc(65_536, 1);
  for (let i = 0; i < 65_535; i++) child.stdout.write(chunk);
  child.stdout.write(chunk.subarray(0, 65_500));
  tick(120);
  const view = screen();
  assert.match(view, fixed ? /Stopping/ : /REC 1491:18/);
  input(f8);
  assert.equal(child.stdin.read().toString(), "q\n");
  child.emit("close", 0);
  await flush();
  const { error } = results[0];
  if (fixed) {
    assert.equal(error.constructor.name, "RecordingError");
    assert.match(notifications[0], /WAV size limit/);
  } else {
    assert.ok(error instanceof RangeError);
    assert.equal(error.code, "ERR_OUT_OF_RANGE");
    assert.match(error.stack, /wav \(.*recorder\.ts:33:/);
    assert.match(notifications[0], /Codex Voice failed/);
  }
  assert.equal(uploads.length, 0);
  console.log("RIFF size:", { view, error: error.message, notifications, uploads: uploads.length });
});

const frame = Buffer.alloc(5760, 0x20);
frame.fill(0, frame.length - 2);
const waves = [];
for (const split of [false, true]) {
  await replay(async ({ children: [child], tick, screen, input, uploads, notifications }) => {
    for (let i = 0; i < 17; i++) {
      tick(119);
      if (split) {
        child.stdout.write(frame.subarray(0, -2));
        child.stdout.write(frame.subarray(-2));
      } else child.stdout.write(frame);
      tick(1);
    }
    const view = screen();
    assert.equal(view.includes("Silent"), split && !fixed);
    if (fixed) assert.ok(view.includes("▆".repeat(16)));
    input(f8);
    child.emit("close", 0);
    await flush();
    assert.deepEqual(notifications, []);
    assert.equal(uploads.length, 1);
    const wav = Buffer.from(await uploads[0].arrayBuffer());
    assert.deepEqual(wav.subarray(44), Buffer.concat(Array(17).fill(frame)));
    waves.push(wav);
    console.log("meter:", { split, view, pcmBytes: wav.length - 44 });
  });
}
assert.deepEqual(waves[0], waves[1]);
console.log("Both WAVs are byte-for-byte identical.");
