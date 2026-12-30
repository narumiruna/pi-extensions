import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { Command } from "./index.js";

let root: string;
let debug: Awaited<ReturnType<typeof load>>;

async function load() {
  const cwd = join(root, "workspace");
  const agentDir = join(root, "agent");
  const extensions = join(cwd, ".pi", "extensions");
  await mkdir(extensions, { recursive: true });
  await symlink(import.meta.dirname, join(extensions, "pi-debug"), "dir");
  vi.stubEnv("HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");
  const pi: typeof import("@earendil-works/pi-coding-agent") = await import(
    new URL("./bundle/index.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href
  );
  const settingsManager = pi.SettingsManager.inMemory();
  settingsManager.setProjectTrusted(true);
  const loader = new pi.DefaultResourceLoader({ cwd, agentDir, settingsManager });
  await loader.reload();
  const loaded = loader.getExtensions();
  assert.deepEqual(loaded.errors, []);
  const [extension] = loaded.extensions;
  const tool = extension.tools.get("pi_debug")?.definition;
  assert.ok(tool);
  assert.equal(tool.executionMode, "sequential");

  return {
    async call(args: Command, signal?: AbortSignal) {
      const result = await tool.execute("test", args, signal, undefined, {} as ExtensionToolContext);
      const [part] = result.content;
      assert.equal(part.type, "text");
      assert.ok(!part.text.includes("\x1b"));
      assert.ok(Buffer.byteLength(part.text) <= 50 * 1024);
      if (result.isError) throw new Error(part.text);
      return part.text;
    },
    async emit(name: string) {
      const handlers = extension.handlers.get(name);
      assert.ok(handlers?.length);
      for (const handler of handlers) await handler();
    },
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-debug-test-"));
  debug = await load();
});
afterEach(async () => {
  try {
    await debug?.call({ action: "stop" });
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

test("drives the real editor, prompts, mock replies and cancellation without logging content", async () => {
  const { call } = debug;
  await assert.rejects(call({ action: "screen" }), /start first/);
  await assert.rejects(call({ action: "start", extensions: ["pi-debug"] }), /Unknown workspace/);
  assert.match(await call({ action: "start" }), /^Pi 80x24 .*idle.*fullscreen/);
  await assert.rejects(call({ action: "start" }), /already started/);
  await assert.rejects(call({ action: "send" }), /requires text or keys/);
  await assert.rejects(call({ action: "resize", cols: 40 }), /requires cols and rows/);
  const draft = await call({ action: "send", text: "你好 👩‍💻 test", keys: ["Left"] });
  assert.match(draft, /cursor 12,\d+.*你好 👩‍💻 test/s);
  assert.match(await call({ action: "send", keys: ["Enter"], waitFor: "pending replies: 1" }), /working/);
  assert.match(await call({ action: "reply", text: "**收到**", waitFor: "收到" }), /done.*收到/s);
  await call({ action: "send", text: "cancel me", keys: ["Enter"], waitFor: "pending replies: 1" });
  await call({ action: "send", keys: ["Esc"], waitFor: "pending replies: 0" });
  await assert.rejects(call({ action: "reply", text: "late" }), /No mock request/);
  const log = await call({ action: "log" });
  assert.match(log, /model\.reply.*model\.abort.*agent_settled aborted/s);
  assert.doesNotMatch(log, /你好|收到|cancel me/);
  assert.match(await call({ action: "send", keys: ["Ctrl+D"] }), /Pi exited \(0\)/);
  await assert.rejects(call({ action: "screen" }), /start first/);
});

test("loads workspace source and follows a fullscreen handoff back to regular Pi", async () => {
  const { call } = debug;
  await call({ action: "start", extensions: ["pi-notes", "pi-btw"], tuiMode: "regular" });
  await call({ action: "send", text: "/notes", keys: ["Enter"], waitFor: "Create a note" });
  const narrow = await call({ action: "resize", cols: 42, rows: 12 });
  assert.match(narrow, /^Pi 42x12 .*regular.*Pi Notes/s);
  await call({ action: "send", keys: ["Esc"] });
  const side = await call({
    action: "send",
    text: "/btw side question",
    keys: ["Enter"],
    waitFor: "pending replies: 1",
  });
  assert.match(side, /fullscreen.*side question/s);
  await call({ action: "reply", text: "side answer", waitFor: "side answer" });
  assert.match(await call({ action: "send", keys: ["Ctrl+C"], waitFor: "regular" }), /\/project/);
  assert.doesNotMatch(await call({ action: "screen" }), /side answer/);
});

test("uses an empty home, project and environment and drops them when the branch changes", async () => {
  vi.stubEnv("PI_DEBUG_SENTINEL", "host-only");
  const { call, emit } = debug;
  await call({ action: "start" });
  await call({
    action: "send",
    text: '!touch scratch && test -z "$PI_DEBUG_SENTINEL" && echo $HOME:$PWD:$PI_OFFLINE',
    keys: ["Enter"],
    waitFor: "/home/pi:/project:1",
  });
  await emit("session_tree");
  await assert.rejects(call({ action: "screen" }), /start first/);
  await call({ action: "start" });
  await call({
    action: "send",
    text: "!test ! -e scratch && echo fresh-project:$PWD",
    keys: ["Enter"],
    waitFor: "fresh-project:/project",
  });
  await emit("session_shutdown");
  await emit("session_shutdown");
  await assert.rejects(call({ action: "screen" }), /start first/);
});

test("rejects overlapping requests and closes a cancelled wait", async () => {
  const { call } = debug;
  await call({ action: "start" });
  const controller = new AbortController();
  const wait = call({ action: "screen", waitFor: "never shown" }, controller.signal);
  await assert.rejects(call({ action: "log" }), /previous pi_debug action/);
  controller.abort();
  await assert.rejects(wait, { name: "AbortError" });
  await assert.rejects(call({ action: "screen" }), /start first/);
});
