// Node 26.15.1, Git and tar. No hardware, network, or account required.
import assert from "node:assert/strict";
import cp from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { mock } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transformSync } from "esbuild";

const run = process.argv[2] ?? "all";
assert.ok(["all", "voice", "usage"].includes(run));

// The counterexamples predate both fixes. Keep the snapshot under lean/ so
// Node resolves the same installed dependencies that the manifest checks.
const repo = new URL("../", import.meta.url);
const revision = "d99712c8f5f1d1869d6208e3b0a47b35f6acbcf9";
const archive = cp.execFileSync(
  "git",
  ["--no-lazy-fetch", "archive", "--format=tar.gz", revision, "packages/pi-codex-voice", "packages/pi-usage"],
  { cwd: repo },
);
mkdirSync(new URL("./.lake/", import.meta.url), { recursive: true });
using snapshot = mkdtempDisposableSync(new URL("./.lake/voice-usage-", import.meta.url));
const sources = pathToFileURL(`${snapshot.path}/`);
cp.execFileSync("tar", ["-xzf", "-"], { cwd: sources, input: archive });

const home = fileURLToPath(new URL("home", sources));
process.env.HOME = home;
process.env.PI_CODING_AGENT_DIR = `${home}/agent`;
process.env.PATH = "";
const manifest = readFileSync(new URL("voice-usage.sha256", import.meta.url), "utf8");
function checkSources() {
  for (const line of manifest.trim().split("\n")) {
    const [hash, file] = line.split("  ");
    const root = file.startsWith("packages/") ? sources : repo;
    assert.equal(
      createHash("sha256")
        .update(readFileSync(new URL(file, root)))
        .digest("hex"),
      hash,
      file,
    );
  }
}
checkSources();
const packages = new URL("packages/", sources);
const hook = registerHooks({
  // Node's strip-only loader cannot compile TypeScript constructor parameter properties.
  load(url, context, next) {
    if (!url.startsWith(new URL("pi-usage/src/", packages).href) || !url.endsWith(".ts")) return next(url, context);
    const { code } = transformSync(readFileSync(new URL(url), "utf8"), {
      loader: "ts",
      format: "esm",
      target: "esnext",
    });
    return { format: "module", source: code, shortCircuit: true };
  },
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(packages.href) && name.startsWith(".") && name.endsWith(".js")) {
      const ts = name.replace(/\.js$/, ".ts");
      if (existsSync(new URL(ts, context.parentURL))) return next(ts, context);
    }
    return next(name, context);
  },
});
const denyNetwork = () => assert.fail("Unexpected network request");
globalThis.fetch = denyNetwork;
if (run !== "usage") await voice();
if (run !== "voice") await usage();
hook.deregister();
checkSources();
console.log(`Verified source hashes for ${revision} and installed Pi files before and after replay.`);

async function voice() {
  assert.equal(process.platform, "darwin", "Use macOS for this replay");
  const interactive = new URL("node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/", repo);
  const { InteractiveMode } = await import(new URL("interactive-mode.js", interactive));
  const { CustomEditor } = await import(new URL("components/custom-editor.js", interactive));
  const { KeybindingsManager } = await import(new URL("../../core/keybindings.js", interactive));
  const { getEditorTheme, initTheme } = await import(new URL("theme/theme.js", interactive));
  const { TuiMainScreen, Container } = await import("@earendil-works/pi-tui");
  initTheme("dark");
  const { default: codexVoice } = await import(new URL("pi-codex-voice/src/index.ts", packages));
  const { microphones } = await import(new URL("pi-codex-voice/src/recorder.ts", packages));
  const provider = "openai-codex";
  const baseUrl = "https://chatgpt.com/backend-api";
  const registry = {
    getAll: () => [{ provider, baseUrl }],
    getProvider: () => ({ id: provider, baseUrl, auth: { oauth: {} } }),
    isUsingOAuth: () => true,
    getProviderAuthStatus: () => ({ configured: true }),
    getProviderAuth: denyNetwork,
  };
  const hooks = new Map();
  const shortcuts = new Map();
  const children = [];
  const lists = [];
  let input = "A";
  mock.method(cp, "execFile", (bin, args, _opts, cb) => {
    assert.equal(bin, "ffmpeg");
    assert.deepEqual(args.slice(1), ["-f", "avfoundation", "-list_devices", "true", "-i", ""]);
    lists.push(input);
    const stderr = ["AVFoundation video devices:", "[0] Camera", "AVFoundation audio devices:", `[0] ${input}`]
      .map((line) => `[AVFoundation indev @ 0x1234] ${line}\n`)
      .join("");
    cb({ code: 251 }, "", stderr);
  });
  mock.method(cp, "spawn", (bin, args) => {
    assert.equal(bin, "ffmpeg");
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      args,
      kill: () => assert.fail("unexpected kill"),
    });
    children.push(child);
    return child;
  });
  syncBuiltinESMExports();
  try {
    const ui = new TuiMainScreen({ columns: 90, rows: 25 });
    ui.stopped = true;
    const keybindings = new KeybindingsManager();
    const editor = new CustomEditor(ui, getEditorTheme(), keybindings);
    const editorContainer = new Container();
    editorContainer.addChild(editor);
    ui.addChild(editorContainer);
    ui.setFocus(editor);
    const mode = Object.assign(Object.create(InteractiveMode.prototype), {
      ui,
      keybindings,
      editor,
      defaultEditor: editor,
      editorContainer,
      extensionDialogs: [],
      extensionOverlays: new Map(),
      extensionTerminalInputSubscriptions: new Set(),
      runtimeHost: { session: { agent: {}, sessionManager: { getCwd: () => home } } },
      programStatus: { setBlocked() {} },
      showExtensionNotify: assert.fail,
      showError: assert.fail,
    });
    codexVoice({
      registerShortcut: (id, shortcut) => shortcuts.set(id, shortcut),
      registerCommand() {},
      on: (event, handler) => hooks.set(event, handler),
    });
    mode.setupExtensionShortcuts({ getShortcuts: () => shortcuts, getModelRegistry: () => registry });
    const ctx = { mode: "tui", ui: mode.createExtensionUIContext() };
    await hooks.get("session_start")({}, ctx);
    const key = async (data) => {
      ui.handleTerminalInput(data);
      await flush();
    };
    const f8 = "\x1b[19~";
    await key(f8);
    const selector = ui.getFocusedComponent();
    assert.deepEqual(selector.options, ["[0] A"]);
    assert.equal(children.length, 0);
    // While the actual Pi selector is open, change only the FFmpeg fixture. Observe
    // the new mapping with the unmodified package parser, not a substitute lookup.
    input = "B";
    const live = await microphones(new AbortController().signal);
    assert.deepEqual(live, [{ index: 0, name: "B" }]);
    assert.deepEqual(selector.options, ["[0] A"]);
    await key("\r");
    assert.equal(children.length, 1);
    const child = children[0];
    const argument = child.args[child.args.indexOf("-i") + 1];
    assert.equal(argument, `:${live[0].index}`);
    assert.deepEqual(lists, ["A", "B"]); // The second call above was the independent observation.
    await key("\x1b");
    assert.equal(child.stdin.read().toString(), "q\n");
    child.emit("close", 0);
    await flush();
    await key(f8);
    assert.deepEqual(lists, ["A", "B", "B"]);
    const retry = ui.getFocusedComponent().options;
    assert.deepEqual(retry, ["[0] B"]);
    assert.equal(children.length, 1);
    await key("\x1b");
    await hooks.get("session_shutdown")({}, ctx);
    assert.equal(editor.getText(), "");
    console.log("voice", { confirmed: selector.options[0], live, argument, retry, starts: children.length });
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
}

async function usage() {
  const api = await import(new URL("pi-usage/src/index.ts", packages));
  const adapter = api.SUPPORTED_ADAPTERS.find((item) => item.id === "zai");
  const auth = {
    model: { id: "demo", provider: "zai", baseUrl: "https://example.invalid" },
    headers: {},
    apiKey: "fixture",
    secrets: [],
    fingerprint: "fixture",
  };
  async function query(number, percentage, subscriptions = []) {
    const limits = [{ type: "CREDIT_LIMIT", unit: 3, number, percentage }];
    const requests = [];
    globalThis.fetch = async (url) => {
      const path = new URL(url).pathname;
      requests.push(path);
      return Response.json({ data: path.endsWith("/subscription/list") ? subscriptions : { limits } });
    };
    try {
      const report = await api.queryProviderUsage(adapter, auth, new AbortController().signal, 5000, async () => {});
      assert.deepEqual(requests, ["/api/monitor/usage/quota/limit", "/api/biz/subscription/list"]);
      assert.equal(report.buckets.length, 1);
      return report;
    } finally {
      globalThis.fetch = denyNetwork;
    }
  }
  const quota = await query(5, 85.5);
  const full = api.formatUsageReport(quota, "current");
  const compact = api.formatUsageStatusline(quota);
  assert.equal(quota.buckets[0].remaining, 14.5);
  assert.match(full, / 15% left/);
  assert.equal(compact, "zai 5h:14%");
  console.log("percentage", { remaining: quota.buckets[0].remaining, full: full.split("\n").at(-1), compact });
  const short = await query(1 / 256, 0);
  const detail = api.formatUsageReport(short, "current");
  const status = api.formatUsageStatusline(short);
  assert.equal(short.buckets[0].windowMinutes, 0);
  assert.match(detail, /0h window:/);
  assert.equal(status, "zai 5h:100%");
  console.log("window", { minutes: short.buckets[0].windowMinutes, detail: detail.split("\n").at(-1), status });
  const valid = { productName: "Active", status: "VALID", inCurrentPeriod: true };
  const expired = { productName: "Past", status: "INVALID", inCurrentPeriod: false, nextRenewTime: 8640000000000000 };
  const before = [valid, expired];
  const after = [valid, { ...expired, nextRenewTime: expired.nextRenewTime + 1 }];
  assert.deepEqual(api.normalizeZaiSubscriptionPayload({ data: before }), { name: "Active" });
  assert.throws(() => api.normalizeZaiSubscriptionPayload({ data: after }), {
    name: "RangeError",
    message: "Invalid time value",
  });
  const control = await query(5, 0, before);
  const dropped = await query(5, 0, after);
  assert.deepEqual(control.notes, ["Plan: Active"]);
  assert.equal(dropped.notes, undefined);
  assert.deepEqual(dropped.buckets, control.buckets);
  console.log("renewal", {
    boundary: control.notes,
    plusOne: dropped.notes,
    normalizer: "RangeError: Invalid time value",
  });
}
