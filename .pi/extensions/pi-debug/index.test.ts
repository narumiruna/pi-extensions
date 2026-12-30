import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Check } from "typebox/value";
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

  const run = async (args: Command, signal?: AbortSignal) => {
    const result = await tool.execute("test", args, signal, undefined, {} as ExtensionToolContext);
    const [part] = result.content;
    assert.equal(part.type, "text");
    assert.ok(!part.text.includes("\x1b"));
    assert.ok(Buffer.byteLength(part.text) <= 50 * 1024);
    if (result.isError) {
      assert.equal(result.structuredContent, undefined);
      throw new Error(part.text);
    }
    assert.ok(tool.outputSchema);
    assert.ok(Check(tool.outputSchema, result.structuredContent));
    assert.ok(Buffer.byteLength(JSON.stringify(result.structuredContent)) <= 50 * 1024);
    return { text: part.text, data: result.structuredContent };
  };

  return {
    tool,
    run,
    async call(args: Command, signal?: AbortSignal) {
      return (await run(args, signal)).text;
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

test("registers pi_debug for codemode without activating it directly", () => {
  assert.equal(debug.tool.exposure, "codemode");
  assert.ok(debug.tool.outputSchema);
});

test("drives the real editor, prompts, mock replies and cancellation without logging content", async () => {
  const { call, run } = debug;
  await assert.rejects(call({ action: "screen" }), /start first/);
  await assert.rejects(call({ action: "start", extensions: ["pi-debug"] }), /Unknown workspace/);
  const start = await run({ action: "start" });
  assert.match(start.text, /^Pi 80x24 .*idle.*fullscreen/);
  assert.partialDeepStrictEqual(start.data, {
    kind: "screen",
    cols: 80,
    rows: 24,
    status: "idle",
    tuiMode: "fullscreen",
    pendingReplies: 0,
    text: start.text.split("\n").slice(1).join("\n"),
    truncated: false,
  });
  await assert.rejects(call({ action: "start" }), /already started/);
  await assert.rejects(call({ action: "send" }), /requires text or keys/);
  await assert.rejects(call({ action: "resize", cols: 40 }), /requires cols and rows/);
  const draft = await run({ action: "send", text: "你好 👩‍💻 test", keys: ["Left"] });
  assert.match(draft.text, /cursor 12,\d+.*你好 👩‍💻 test/s);
  const editorRow = draft.text.split("\n").findIndex((line) => line.includes("你好 👩‍💻 test"));
  assert.partialDeepStrictEqual(draft.data, { cursor: { col: 12, row: editorRow } });
  const pending = await run({ action: "send", keys: ["Enter"], waitFor: "pending replies: 1" });
  assert.match(pending.text, /working/);
  assert.partialDeepStrictEqual(pending.data, { pendingReplies: 1 });
  assert.match(await call({ action: "reply", text: "**收到**", waitFor: "收到" }), /done.*收到/s);
  await call({ action: "send", text: "cancel me", keys: ["Enter"], waitFor: "pending replies: 1" });
  await call({ action: "send", keys: ["Esc"], waitFor: "pending replies: 0" });
  await assert.rejects(call({ action: "reply", text: "late" }), /No mock request/);
  const log = await run({ action: "log" });
  assert.match(log.text, /model\.reply.*model\.abort.*agent_settled aborted/s);
  assert.doesNotMatch(log.text, /你好|收到|cancel me/);
  assert.deepEqual(log.data, { kind: "log", events: log.text.split("\n") });
  const exit = await run({ action: "send", keys: ["Ctrl+D"] });
  assert.match(exit.text, /Pi exited \(0\)/);
  assert.deepEqual(exit.data, { kind: "exited" });
  await assert.rejects(call({ action: "screen" }), /start first/);
});

test("loads workspace source and follows a fullscreen handoff back to regular Pi", async () => {
  const { call, run } = debug;
  await call({ action: "start", extensions: ["pi-notes", "pi-btw"], tuiMode: "regular" });
  await call({ action: "send", text: "/notes", keys: ["Enter"], waitFor: "Create a note" });
  const narrow = await run({ action: "resize", cols: 42, rows: 12 });
  assert.match(narrow.text, /^Pi 42x12 .*regular.*Pi Notes/s);
  assert.partialDeepStrictEqual(narrow.data, { cols: 42, rows: 12, tuiMode: "regular", cursor: null });
  await call({ action: "send", keys: ["Esc"] });
  const side = await run({
    action: "send",
    text: "/btw side question",
    keys: ["Enter"],
    waitFor: "pending replies: 1",
  });
  assert.match(side.text, /fullscreen.*side question/s);
  assert.partialDeepStrictEqual(side.data, { tuiMode: "fullscreen", pendingReplies: 1 });
  await call({ action: "reply", text: "side answer", waitFor: "side answer" });
  assert.match(await call({ action: "send", keys: ["Ctrl+C"], waitFor: "regular" }), /\/project/);
  const back = await run({ action: "screen" });
  assert.doesNotMatch(back.text, /side answer/);
  assert.partialDeepStrictEqual(back.data, { tuiMode: "regular" });
  assert.deepEqual(await run({ action: "stop" }), { text: "Pi stopped.", data: { kind: "stopped" } });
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

test("returns the last screen on timeout and keeps the session usable", async () => {
  await debug.call({ action: "start" });
  await assert.rejects(debug.call({ action: "screen", waitFor: "never shown" }), /Timed out.*\nPi 80x24/);
  assert.match(await debug.call({ action: "screen" }), /^Pi 80x24/);
}, 10_000);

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
