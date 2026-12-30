import assert from "node:assert/strict";
import { Check } from "typebox/value";
import { afterEach, beforeEach, test, vi } from "vitest";
import { createHarness } from "../test-harness.js";
import type { Command } from "./index.js";

let debug: ReturnType<typeof load>;

function load() {
  const harness = createHarness();
  const tool = harness.tool;
  const run = async (args: Command, signal?: AbortSignal) => {
    const result = await harness.execute(args, signal);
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
    run,
    async call(args: Command, signal?: AbortSignal) {
      return (await run(args, signal)).text;
    },
    emit: harness.emit,
  };
}

beforeEach(() => {
  debug = load();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await debug.call({ action: "stop" });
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

test("inspects live sandbox registrations and a styled frame without copying the screen into logs", async () => {
  const { call, run } = debug;
  await call({ action: "start", extensions: ["pi-notes"] });
  await assert.rejects(call({ action: "replay" }), /record: true/);
  await call({
    action: "send",
    text: "/notes",
    keys: ["Enter"],
    waitFor: { contains: "Create a note", cursor: "hidden", stableMs: 80 },
  });
  assert.match(await call({ action: "diff" }), /Pi Notes/);
  const info = await run({ action: "inspect" });
  assert.partialDeepStrictEqual(info.data, {
    target: "sandbox",
    extensions: [{ name: "pi-notes", loaded: true }],
    commands: ["notes"],
    errors: [],
    screen: { tuiMode: "fullscreen", status: "idle" },
  });
  assert.match(info.text, /ui_prompt_start/);
  assert.doesNotMatch(info.text, /Create a note|\/repo|\/home/);
  await call({ action: "baseline" });
  assert.partialDeepStrictEqual((await run({ action: "diff" })).data, { changes: [], cursor: null, dimensions: null });
  assert.match(await call({ action: "styles" }), /"foreground":(?:\d+|"#)/);
  await call({ action: "send", keys: ["Esc"], waitFor: { absent: "Create a note" } });
  await call({ action: "send", text: "draft-私密", waitFor: { contains: "draft-私密" } });
  assert.match(await call({ action: "diff" }), /draft-私密/);
  assert.doesNotMatch(await call({ action: "inspect" }), /draft-私密/);
  await call({ action: "stop" });
  await call({ action: "start" });
  assert.doesNotMatch(await call({ action: "diff" }), /draft-私密|Pi Notes/);
}, 15_000);

test("drives every simulated model outcome, then resumes ordinary replies", async () => {
  const { call } = debug;
  await call({ action: "start" });
  const ask = () => call({ action: "send", text: "sample", keys: ["Enter"], waitFor: { pendingReplies: 1 } });
  for (const outcome of ["http429", "http500", "timeout", "disconnect"] as const) {
    await ask();
    const response = await call({ action: "reply", outcome, waitFor: { status: "error", pendingReplies: 0 } });
    assert.match(
      response,
      outcome === "disconnect"
        ? /Partial response.*Simulated provider disconnect/s
        : outcome === "timeout"
          ? /Simulated provider timeout/
          : new RegExp(`Simulated HTTP ${outcome.slice(4)}`),
    );
  }
  await ask();
  await assert.rejects(call({ action: "reply", outcome: "empty", text: "disallowed" }), /accept text/);
  await call({ action: "reply", outcome: "empty", waitFor: { status: "done" } });
  await ask();
  await call({ action: "reply", outcome: "tool", waitFor: { contains: "Mock tool completed.", pendingReplies: 1 } });
  await call({
    action: "reply",
    outcome: "stream",
    text: "streamed response",
    waitFor: { status: "done", contains: "streamed response" },
  });
  assert.match(await call({ action: "inspect" }), /tool_execution_start.*tool_execution_end/);
  await ask();
  await call({ action: "reply", text: "normal again", waitFor: { status: "done", contains: "normal again" } });
}, 15_000);

test("replays a frozen recording at multiple sizes in fresh terminals and reports the failing step, not its text", async () => {
  const { call, run } = debug;
  await call({ action: "start", record: true });
  await call({ action: "send", text: "private-step", waitFor: "80x24" });
  const sizes = [
    { cols: 40, rows: 14 },
    { cols: 80, rows: 24 },
  ];
  const result = await run({ action: "replay", sizes });
  assert.deepEqual(result.data, {
    kind: "replay",
    steps: 2,
    runs: [
      { ...sizes[0], status: "failed", checks: 0, failedStep: 2, reason: "wait timed out" },
      { ...sizes[1], status: "passed", checks: 1 },
    ],
  });
  assert.doesNotMatch(result.text, /private-step/);
  assert.doesNotMatch(await call({ action: "screen" }), /private-stepprivate-step/);
  await call({ action: "send", text: "not-in-recording" });
  assert.partialDeepStrictEqual((await run({ action: "replay" })).data, { steps: 2 });
  const screen = await call({ action: "screen" });
  assert.match(screen, /private-step/);
  assert.doesNotMatch(screen, /not-in-recording/);
  await debug.emit("session_tree", {});
  await assert.rejects(call({ action: "replay" }), /start first/);
}, 20_000);

test("loads workspace source and follows a fullscreen handoff back to regular Pi", async () => {
  const { call, run } = debug;
  await call({ action: "start", extensions: ["pi-notes", "pi-btw"], tuiMode: "regular" });
  await call({ action: "send", text: "/notes", keys: ["Enter"], waitFor: "Create a note" });
  const narrow = await run({ action: "resize", cols: 42, rows: 12 });
  assert.match(narrow.text, /^Pi 42x12 .*regular.*Pi Notes/s);
  assert.partialDeepStrictEqual(narrow.data, { cols: 42, rows: 12, tuiMode: "regular", cursor: null });
  assert.match(await call({ action: "styles" }), /"foreground":(?:\d+|"#)/);
  await call({ action: "send", keys: ["Esc"] });
  const side = await run({
    action: "send",
    text: "/btw side question",
    keys: ["Enter"],
    waitFor: { pendingReplies: 1, tuiMode: "fullscreen", contains: "side question" },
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
  await emit("session_tree", { oldLeafId: "old", newLeafId: "new" });
  await assert.rejects(call({ action: "screen" }), /start first/);
  await call({ action: "start" });
  await call({
    action: "send",
    text: "!test ! -e scratch && echo fresh-project:$PWD",
    keys: ["Enter"],
    waitFor: "fresh-project:/project",
  });
  await emit("session_shutdown", { reason: "quit" });
  await emit("session_shutdown", { reason: "quit" });
  await assert.rejects(call({ action: "screen" }), /start first/);
  await assert.rejects(call({ action: "inspect" }), /start first/);
});

test("keeps the initial diff baseline after start and explicit baseline timeouts", async () => {
  const { call, run } = debug;
  await assert.rejects(call({ action: "start", waitFor: "never-shown" }), /Timed out.*\nPi 80x24/);
  await call({ action: "resize", cols: 64, rows: 18 });
  const diff = async () => (await run({ action: "diff" })).data;
  const expected = { kind: "diff", dimensions: { before: { cols: 80, rows: 24 }, after: { cols: 64, rows: 18 } } };
  assert.partialDeepStrictEqual(await diff(), expected);
  await assert.rejects(call({ action: "baseline", waitFor: "never-shown" }), /Timed out.*\nPi 64x18/);
  assert.partialDeepStrictEqual(await diff(), expected);
  await call({ action: "baseline" });
  assert.partialDeepStrictEqual(await diff(), { kind: "diff", dimensions: null });
}, 15_000);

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
