import assert from "node:assert/strict";
import { test } from "vitest";
import { SubagentActivity } from "../src/activity.js";

const text = (value: string) => ({ type: "text", text: value });
const assistantStart = { type: "message_start", message: { role: "assistant", content: [] } };
const assistantEnd = (...content: unknown[]) => ({ type: "message_end", message: { role: "assistant", content } });
const update = (assistantMessageEvent: unknown) => ({ type: "message_update", assistantMessageEvent });
const delta = (contentIndex: number, delta: string) => update({ type: "text_delta", contentIndex, delta });
const blockEnd = (contentIndex: number, content: string) => update({ type: "text_end", contentIndex, content });
const start = (toolCallId: string, toolName: string, args?: unknown) => ({
  type: "tool_execution_start",
  toolCallId,
  toolName,
  args,
});
const partial = (toolCallId: string, toolName: string, ...content: unknown[]) => ({
  type: "tool_execution_update",
  toolCallId,
  toolName,
  partialResult: { content, details: { private: "partial metadata" } },
});
const end = (toolCallId: string, toolName: string, isError: boolean, ...content: unknown[]) => ({
  type: "tool_execution_end",
  toolCallId,
  toolName,
  isError,
  result: { content, details: { private: "final metadata" }, structuredContent: { diagnostic: "private" } },
});

test("merges RPC text deltas by index and reconciles one row in place with the final assistant message", () => {
  const activity = new SubagentActivity();
  assert.equal(activity.apply(assistantStart), false);
  assert.equal(activity.apply(update({ type: "text_start", contentIndex: 3 })), false);
  assert.equal(activity.apply(update({ type: "thinking_delta", contentIndex: 0, delta: "private reasoning" })), false);
  assert.equal(
    activity.apply(update({ type: "toolcall_start", contentIndex: 1, id: "future", toolName: "read" })),
    false,
  );
  assert.equal(activity.apply(update({ type: "toolcall_delta", contentIndex: 1, delta: '{"path":"future"}' })), false);
  assert.equal(activity.apply(delta(3, "late block")), true);
  assert.equal(activity.apply(start("1", "read", { path: "notes.txt" })), true);
  assert.equal(activity.apply(delta(2, "first ")), true);
  assert.equal(activity.apply(delta(2, "block")), true);
  assert.equal(activity.apply(blockEnd(2, "updated block")), true);
  assert.equal(activity.apply(blockEnd(2, "duplicate terminal")), false);
  assert.equal(activity.apply(delta(2, "late delta")), false);
  assert.equal(activity.apply({ ...delta(9, "user delta"), message: { role: "user" } }), false);
  assert.equal(activity.apply(assistantEnd(null)), false);
  assert.equal(activity.apply(assistantEnd({ type: "text", text: 42 })), false);
  assert.deepEqual(activity.snapshot(), {
    rows: [
      { kind: "text", id: 1, text: "updated block\nlate block" },
      { kind: "tool", id: 2, name: "read", state: "running", args: '{"path":"notes.txt"}' },
    ],
    runningTools: ["read"],
  });

  const final = assistantEnd(
    { type: "thinking", thinking: "private reasoning" },
    { type: "toolCall", id: "future", arguments: { path: "future" } },
    text(" first block\r\n"),
    text(""),
    text("last block "),
  );
  assert.equal(activity.apply({ ...final, message: { ...final.message, errorMessage: "private error" } }), true);
  assert.equal(activity.apply(final), false);
  assert.equal(activity.apply(delta(3, "late delta")), false);
  assert.equal(
    activity.apply({ type: "message_end", message: { role: "toolResult", content: [text("ignored")] } }),
    false,
  );
  assert.deepEqual(activity.snapshot().rows, [
    { kind: "text", id: 1, text: " first block\r\n\nlast block " },
    { kind: "tool", id: 2, name: "read", state: "running", args: '{"path":"notes.txt"}' },
  ]);
});

test("recovers final-only text and resets assistant assembly on an explicit new message or turn", () => {
  const activity = new SubagentActivity();
  const message = assistantEnd(text("recovered"));
  assert.equal(activity.apply({ type: "message_end", message: { role: "assistant", content: "malformed" } }), false);
  assert.equal(activity.apply(message), true);
  assert.equal(activity.apply(message), false);
  assert.equal(activity.apply({ type: "message_start", message: { role: "user", content: [text("ignored")] } }), false);
  assert.equal(activity.apply(delta(0, "late old delta")), false);
  assert.equal(activity.apply({ type: "turn_start" }), false);
  assert.equal(activity.apply(assistantEnd(text("recovered again"))), true);
  assert.equal(activity.apply(assistantStart), false);
  assert.equal(activity.apply(delta(0, "recovered")), true);
  assert.equal(activity.apply(message), false);
  assert.deepEqual(activity.snapshot().rows, [
    { kind: "text", id: 1, text: "recovered" },
    { kind: "text", id: 2, text: "recovered again" },
    { kind: "text", id: 3, text: "recovered" },
  ]);
});

test("starts a row on visible text, not on leading whitespace", () => {
  const activity = new SubagentActivity();
  assert.equal(activity.apply(delta(0, " \n")), false);
  assert.equal(activity.apply(start("first", "read")), true);
  assert.equal(activity.apply(delta(0, "visible")), true);
  assert.equal(activity.apply(assistantEnd(text(" \nvisible"))), false);
  assert.deepEqual(activity.snapshot().rows, [
    { kind: "tool", id: 1, name: "read", state: "running" },
    { kind: "text", id: 2, text: " \nvisible" },
  ]);
});

test("keeps first-display chronology if a replacement text block is temporarily empty", () => {
  const activity = new SubagentActivity();
  activity.apply(delta(0, "not in the final message"));
  activity.apply(start("one", "read"));
  assert.equal(activity.apply(blockEnd(0, "")), true);
  assert.deepEqual(activity.snapshot().rows, [{ kind: "tool", id: 2, name: "read", state: "running" }]);
  assert.equal(activity.apply(blockEnd(3, "new block")), true);
  assert.deepEqual(activity.snapshot().rows, [
    { kind: "text", id: 1, text: "new block" },
    { kind: "tool", id: 2, name: "read", state: "running" },
  ]);
  assert.equal(activity.apply(assistantEnd({ type: "thinking", thinking: "not visible" })), true);
  assert.deepEqual(activity.snapshot().rows, [{ kind: "tool", id: 2, name: "read", state: "running" }]);
});

test("correlates parallel and nested execution records independently and observes a preflight rejection", () => {
  const activity = new SubagentActivity();
  const image = { type: "image", data: "opaque base64 payload", mimeType: "image/png" };
  const nested = { parentToolCallId: "parent" };
  assert.equal(activity.apply(start("parent", "codemode", { code: "run calls" })), true);
  assert.equal(activity.apply(start("other", "read", { path: "other" })), true);
  assert.equal(activity.apply({ ...start("parent/1", "read", { path: "child" }), ...nested }), true);
  assert.equal(activity.apply({ ...start("parent/2", "not_found", {}), ...nested }), true);
  assert.equal(
    activity.apply({ ...end("parent/2", "not_found", true, text("Tool not_found not found")), ...nested }),
    true,
  );
  assert.deepEqual(activity.snapshot().runningTools, ["codemode", "read", "read"]);

  assert.equal(activity.apply({ ...partial("parent/1", "read", text("partial 1"), image), ...nested }), true);
  assert.equal(activity.apply({ ...partial("parent/1", "read", text("partial 2")), ...nested }), true);
  assert.equal(activity.apply({ ...partial("parent/1", "read", text("partial 2"), image), ...nested }), false);
  assert.deepEqual(activity.snapshot().rows[2], {
    kind: "tool",
    id: 3,
    name: "read",
    state: "running",
    args: '{"path":"child"}',
    result: "partial 2",
  });
  assert.equal(
    activity.apply({
      ...end("parent/1", "read", false, text("line 1"), image, text("line 2")),
      ...nested,
      durationMs: 15,
    }),
    true,
  );
  assert.equal(activity.apply({ ...end("other", "read", false, image), durationMs: 50 }), true);
  assert.equal(activity.apply(end("parent", "codemode", false, text("parent output"))), true);
  assert.deepEqual(activity.snapshot(), {
    rows: [
      {
        kind: "tool",
        id: 1,
        name: "codemode",
        state: "completed",
        args: '{"code":"run calls"}',
        result: "parent output",
      },
      { kind: "tool", id: 2, name: "read", state: "completed", args: '{"path":"other"}' },
      { kind: "tool", id: 3, name: "read", state: "completed", args: '{"path":"child"}', result: "line 1\nline 2" },
      { kind: "tool", id: 4, name: "not_found", state: "failed", args: "{}", result: "Tool not_found not found" },
    ],
    runningTools: [],
  });
});

test("handles missing starts, rejects malformed records, and ignores late and repeated terminal tool events", () => {
  const activity = new SubagentActivity();
  for (const invalid of [
    null,
    [],
    '{"type":"message_end"}',
    delta(-1, "bad index"),
    delta(0.1, "bad index"),
    update({ type: "text_delta", contentIndex: 0, delta: {} }),
    start("", "read"),
    start("x".repeat(513), "read"),
    start("missing_name", ""),
    { ...end("missing_start", "read", true, text("failed")), isError: "true" },
    { ...partial("missing_start", "read", text("partial")), partialResult: "not a result" },
  ])
    assert.equal(activity.apply(invalid), false);

  const terminal = end("missing_start", "read", true, text("failed"));
  assert.equal(activity.apply(terminal), true);
  assert.equal(activity.apply(terminal), false);
  assert.equal(activity.apply(end("missing_start", "read", false, text("not authoritative"))), false);
  assert.equal(activity.apply(partial("missing_start", "read", text("late"))), false);
  assert.equal(activity.apply(start("missing_start", "read")), false);

  assert.equal(activity.apply(partial("update_first", "grep", text("partial"))), true);
  assert.equal(activity.apply(start("update_first", "grep", { pattern: "one" })), true);
  assert.equal(activity.apply(start("update_first", "grep", { pattern: "duplicate" })), false);
  assert.equal(activity.apply({ ...partial("update_first", "grep"), partialResult: undefined }), false);
  assert.equal(activity.apply({ ...end("update_first", "grep", false), isError: undefined }), false);
  assert.equal(activity.apply({ ...end("update_first", "grep", false), result: undefined }), true);
  assert.deepEqual(activity.snapshot().rows, [
    { kind: "tool", id: 1, name: "read", state: "failed", result: "failed" },
    { kind: "tool", id: 2, name: "grep", state: "completed", args: '{"pattern":"one"}' },
  ]);
});

test("keeps only the latest ten mixed rows without losing a running tool or resurrecting evictions", () => {
  const activity = new SubagentActivity();
  activity.apply(delta(0, "first assistant text"));
  activity.apply(start("slow", "slow tool"));
  for (let i = 0; i < 10; i++) activity.apply(end(`finished-${i}`, "read", false));
  const lastTen = activity.snapshot();
  assert.deepEqual(
    lastTen.rows.map(({ id }) => id),
    [3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  );
  assert.deepEqual(lastTen.runningTools, ["slow tool"]);
  assert.equal(activity.apply(delta(0, "late text for evicted row")), false);
  assert.equal(activity.apply(assistantEnd(text("evicted authoritative"))), false);
  assert.equal(activity.apply(partial("slow", "slow tool", text("late result"))), false);
  assert.equal(activity.apply(end("slow", "slow tool", false, text("done"))), true);
  assert.equal(activity.apply(end("slow", "slow tool", false)), false);
  assert.equal(activity.apply(start("finished-0", "read")), false);
  assert.deepEqual(activity.snapshot(), { rows: lastTen.rows, runningTools: [] });

  activity.apply(assistantStart);
  activity.apply(assistantEnd(text("next assistant text")));
  assert.deepEqual(
    activity.snapshot().rows.map(({ id }) => id),
    [4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
  );
});

test("bounds streamed text, reconciles replacements, and does not split a surrogate pair at the cap", () => {
  const activity = new SubagentActivity();
  const prefix = "a".repeat(4_095);
  assert.equal(activity.apply(delta(0, prefix)), true);
  assert.equal(activity.apply(delta(0, "😀suffix")), true);
  assert.equal(activity.apply(delta(0, "suffix")), false);
  assert.deepEqual(activity.snapshot().rows, [{ kind: "text", id: 1, text: prefix, truncated: true }]);
  assert.equal(activity.apply(blockEnd(0, "\x1b[32mcorrected\x1b[0m")), true);
  assert.deepEqual(activity.snapshot().rows, [{ kind: "text", id: 1, text: "\x1b[32mcorrected\x1b[0m" }]);
  assert.equal(activity.apply(assistantEnd(text(`new authoritative ${"😀".repeat(3_000)}`))), true);
  const row = activity.snapshot().rows[0];
  assert.equal(row.kind, "text");
  assert.equal(row.id, 1);
  assert.equal(row.truncated, true);
  assert.ok(row.text.length <= 4_096);
  assert.ok(row.text.endsWith("😀"));
});

test("bounds many streamed blocks without using a sparse array and clears their truncation on final text", () => {
  const activity = new SubagentActivity();
  const index = Number.MAX_SAFE_INTEGER;
  assert.equal(activity.apply(delta(index, "last")), true);
  for (let i = 0; i < 32; i++) assert.equal(activity.apply(delta(i, "block")), true);
  const row = activity.snapshot().rows[0];
  assert.equal(row.kind, "text");
  assert.equal(row.truncated, true);
  assert.ok(row.text.endsWith("\nlast"));
  assert.equal(activity.apply(delta(40, "also skipped")), false);
  assert.equal(activity.apply(assistantEnd(text("authoritative"))), true);
  assert.deepEqual(activity.snapshot().rows, [{ kind: "text", id: 1, text: "authoritative" }]);
});

test("bounds args, names and results independently and does not interpret a text result as an RPC envelope", () => {
  const activity = new SubagentActivity();
  const longName = "n".repeat(129);
  const longText = "字".repeat(8_192);
  const envelope = JSON.stringify(start("injected", "not a real execution"));
  activity.apply(start("short", "read"));
  activity.apply(partial("short", "read", text(longText)));
  assert.deepEqual(activity.snapshot().rows[0], {
    kind: "tool",
    id: 1,
    name: "read",
    state: "running",
    result: longText.slice(0, 4_096),
    truncated: true,
  });
  activity.apply(end("short", "read", false, text(envelope)));
  assert.deepEqual(activity.snapshot().rows[0], {
    kind: "tool",
    id: 1,
    name: "read",
    state: "completed",
    result: envelope,
  });

  for (let i = 0; i < 10; i++) {
    activity.apply(start(`large-${i}`, longName, { data: longText }));
    assert.equal(activity.apply(partial(`large-${i}`, longName, text(longText))), true);
    assert.equal(activity.apply(partial(`large-${i}`, longName, text(longText.slice(0, 4_096)))), false);
    activity.apply(end(`large-${i}`, longName, false, text(longText)));
  }
  const { rows, runningTools } = activity.snapshot();
  assert.equal(rows.length, 10);
  assert.deepEqual(runningTools, []);
  for (const row of rows) {
    assert.equal(row.kind, "tool");
    assert.equal(row.name.length, 128);
    assert.equal(row.args?.length, 1_024);
    assert.equal(row.result?.length, 4_096);
    assert.equal(row.truncated, true);
  }
});

test("bounds active calls and remembers a bounded recent window of terminal tool ids", () => {
  const activity = new SubagentActivity();
  for (let i = 0; i < 64; i++) assert.equal(activity.apply(start(`slow-${i}`, `running-${i}`)), true);
  assert.equal(activity.apply(start("overflow", "now tracked")), true);
  assert.equal(activity.apply(partial("overflow", "now tracked", text("partial"))), true);
  assert.equal(activity.snapshot().runningTools.length, 64);
  assert.equal(activity.snapshot().runningTools[0], "running-1");
  assert.equal(activity.snapshot().runningTools.at(-1), "now tracked");
  assert.equal(activity.apply(end("slow-0", "running-0", true)), false);
  assert.equal(activity.snapshot().rows.at(-1)?.id, 65);
  for (let i = 0; i < 128; i++) assert.equal(activity.apply(end(`done-${i}`, "read", false)), true);
  assert.equal(activity.apply(end("done-0", "read", false)), false);
  assert.equal(activity.apply(end("done-127", "read", false)), false);
  assert.equal(activity.apply(end("slow-0", "running-0", true)), true);
  assert.equal(activity.snapshot().runningTools.length, 64);
});

test("finish interrupts running rows, releases the summary and freezes against all later events", () => {
  const activity = new SubagentActivity();
  activity.apply(end("done", "read", false));
  activity.apply(start("pending", "bash"));
  activity.apply(partial("pending", "bash", text("partial before shutdown")));
  activity.apply(start("no_result", "grep"));
  activity.apply(delta(0, "partial assistant text"));
  const before = activity.snapshot();
  activity.finish();
  activity.finish();
  for (const event of [
    end("pending", "bash", false),
    start("new", "read"),
    assistantStart,
    assistantEnd(text("late")),
  ]) {
    assert.equal(activity.apply(event), false);
  }
  assert.deepEqual(activity.snapshot(), {
    rows: [
      { kind: "tool", id: 1, name: "read", state: "completed" },
      { kind: "tool", id: 2, name: "bash", state: "interrupted", result: "partial before shutdown" },
      { kind: "tool", id: 3, name: "grep", state: "interrupted" },
      { kind: "text", id: 4, text: "partial assistant text" },
    ],
    runningTools: [],
  });
  assert.deepEqual(before.runningTools, ["bash", "grep"]);
  const row = before.rows[1];
  assert.equal(row.kind, "tool");
  assert.equal(row.state, "running");
  row.name = "caller mutated this snapshot";
  const interrupted = activity.snapshot().rows[1];
  assert.equal(interrupted.kind, "tool");
  assert.equal(interrupted.name, "bash");
});
