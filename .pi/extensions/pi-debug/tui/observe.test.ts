import assert from "node:assert/strict";
import { Check } from "typebox/value";
import { afterEach, test, vi } from "vitest";
import { diffSchema, diffScreens, screenStyles, stylesSchema, waitForSchema, waitForScreen } from "./observe.js";
import type { Snapshot } from "./output.js";

const screen: Snapshot = {
  kind: "screen",
  cols: 80,
  rows: 24,
  cursor: null,
  status: "idle",
  pendingReplies: 0,
  tuiMode: "fullscreen",
  header: "Pi 80x24 | idle | cursor hidden | fullscreen | pending replies: 0",
  text: "ready",
};
const frame = { screen, lines: ["\x1b[32mready\x1b[0m"] };

afterEach(() => {
  vi.useRealTimers();
});

test("accepts legacy strings and only nonempty, strict structured conditions", () => {
  for (const valid of ["", "x".repeat(256), { cursor: "hidden" }, { cursor: { col: 1, row: 1 } }, { stableMs: 2999 }]) {
    assert.ok(Check(waitForSchema, valid));
  }
  for (const invalid of [
    "x".repeat(257),
    {},
    { status: "idle", typo: true },
    { contains: "" },
    { absent: "x".repeat(257) },
    { cursor: null },
    { cursor: { col: 1 } },
    { cursor: { col: 0, row: 1 } },
    { cursor: { col: 1, row: 1, extra: 2 } },
    { status: "" },
    { tuiMode: "alt" },
    { pendingReplies: -1 },
    { stableMs: 0 },
    { stableMs: 1.5 },
    { stableMs: 3000 },
  ]) {
    assert.ok(!Check(waitForSchema, invalid), JSON.stringify(invalid));
  }
});

test("only legacy strings search the header, including across the newline", async () => {
  for (const condition of [undefined, "", "pending replies: 0\nready", { absent: "idle", cursor: "hidden" } as const]) {
    assert.equal(await waitForScreen(() => frame, condition), frame);
  }
});

test("waits for all predicates to match in the same frame", async () => {
  vi.useFakeTimers();
  const cursor = { col: 2, row: 3 };
  const condition = {
    contains: "ready",
    absent: "busy",
    status: "idle",
    cursor,
    pendingReplies: 0,
    tuiMode: "fullscreen",
  } as const;
  assert.ok(Check(waitForSchema, condition));
  const misses: Partial<Snapshot>[] = [
    { header: "ready", text: "not yet" },
    { text: "ready but busy" },
    { cursor: null },
    { cursor: { col: 1, row: 3 } },
    { cursor: { col: 2, row: 4 } },
    { status: "not idle" },
    { pendingReplies: 1 },
    { tuiMode: "regular" },
  ];
  const last = { ...frame, screen: { ...screen, cursor: { ...cursor } } };
  let index = 0;
  const result = waitForScreen(() => {
    const miss = misses[index++];
    return miss ? { ...frame, screen: { ...screen, cursor, ...miss } } : last;
  }, condition);
  await vi.advanceTimersByTimeAsync(misses.length * 40);
  assert.equal(await result, last);
  assert.equal(vi.getTimerCount(), 0);
});

test("a missed predicate, text, metadata and style-only changes restart the stable interval", async () => {
  vi.useFakeTimers();
  const changed = { screen: { ...screen, text: "ready!" }, lines: ["ready!"] };
  const pending = { ...changed, screen: { ...changed.screen, pendingReplies: 1 } };
  const styled = { ...pending, lines: ["\x1b[1mready!"] };
  const frames = [frame, { ...frame, screen: { ...screen, text: "no" } }, frame, changed, pending, styled];
  let index = 0;
  const result = waitForScreen(() => structuredClone(frames[index++] ?? styled), { contains: "ready", stableMs: 61 });
  await vi.advanceTimersByTimeAsync(260);
  assert.equal(vi.getTimerCount(), 1);
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(await result, styled);
  assert.equal(vi.getTimerCount(), 0);
});

test("times out at three seconds with the last clean screen and leaves subsequent waits usable", async () => {
  vi.useFakeTimers();
  const result = waitForScreen(
    () => (performance.now() < 3000 ? frame : { ...frame, screen: { ...screen, text: "last" } }),
    "missing",
  );
  await vi.advanceTimersByTimeAsync(2999);
  assert.equal(vi.getTimerCount(), 1);
  await vi.advanceTimersByTimeAsync(1);
  assert.deepEqual(await result, { kind: "error", text: `Timed out waiting for screen text.\n${screen.header}\nlast` });
  assert.equal(await waitForScreen(() => frame, { contains: "ready" }), frame);
  assert.equal(vi.getTimerCount(), 0);
});

test("stability cannot extend the deadline or expose the raw lines on timeout", async () => {
  vi.useFakeTimers();
  const result = waitForScreen(() => (performance.now() === 0 ? { ...frame, lines: [""] } : frame), { stableMs: 2999 });
  await vi.advanceTimersByTimeAsync(3000);
  assert.deepEqual(await result, {
    kind: "error",
    text: `Timed out waiting for screen conditions.\n${screen.header}\nready`,
  });
  assert.equal(vi.getTimerCount(), 0);
});

test("diffs visible rows by 1-based position, distinguishing a blank row from a missing one", () => {
  const before = { ...screen, text: "same\nold" };
  const after = { ...screen, text: "same\n你好 👩‍💻\n\nnew", cols: 40, rows: 4, cursor: { col: 8, row: 2 } };
  const diff = diffScreens(before, after);
  assert.ok(Check(diffSchema, diff));
  assert.deepEqual(diff, {
    kind: "diff",
    dimensions: { before: { cols: 80, rows: 24 }, after: { cols: 40, rows: 4 } },
    cursor: { before: null, after: after.cursor },
    changes: [
      { row: 2, before: "old", after: "你好 👩‍💻" },
      { row: 3, before: null, after: "" },
      { row: 4, before: null, after: "new" },
    ],
    truncated: false,
  });
  const reverse = diffScreens(after, before);
  assert.deepEqual(
    reverse.changes,
    diff.changes.map(({ row, before, after }) => ({ row, before: after, after: before })),
  );
  assert.deepEqual(reverse.cursor, { before: after.cursor, after: null });
  assert.deepEqual(diffScreens(after, { ...structuredClone(after), header: "ignored" }), {
    kind: "diff",
    dimensions: null,
    cursor: null,
    changes: [],
    truncated: false,
  });
});

test("diffs do not expose terminal controls or OSC targets", () => {
  const text = "\x1b]8;;secret\x07\x1b[91mvisible\x1b[m\x1b]8;;\x1b\\\x00\u202e";
  assert.deepEqual(diffScreens(screen, { ...screen, text }).changes, [{ row: 1, before: "ready", after: "visible" }]);
});

const plain = { foreground: null, background: null, bold: false, italic: false, inverse: false };

test("uses inclusive display columns for wide text, emoji and combining marks, and resets attributes per row", () => {
  const result = screenStyles(
    ["\x1b[31;44;1;3;7m你👩‍💻e\u0301\x1b[22;23;27mx\x1b[39my\x1b[49mz\x1b[91;103;1mA\x1b[mB\x1b[7mC", "D"],
    20,
  );
  assert.ok(Check(stylesSchema, result));
  assert.deepEqual(result, {
    kind: "styles",
    truncated: false,
    runs: [
      { row: 1, startCol: 1, endCol: 5, foreground: 1, background: 4, bold: true, italic: true, inverse: true },
      { row: 1, startCol: 6, endCol: 6, ...plain, foreground: 1, background: 4 },
      { row: 1, startCol: 7, endCol: 7, ...plain, background: 4 },
      { row: 1, startCol: 8, endCol: 8, ...plain },
      { row: 1, startCol: 9, endCol: 9, ...plain, foreground: 9, background: 11, bold: true },
      { row: 1, startCol: 10, endCol: 10, ...plain },
      { row: 1, startCol: 11, endCol: 11, ...plain, inverse: true },
      { row: 2, startCol: 1, endCol: 1, ...plain },
    ],
  });
});

test("decodes indexed and RGB colors without interpreting color components as attributes", () => {
  const line = "\x1b[38;5;0;48;2;1;3;7mA\x1b[38:2::255:0:16;48:5:231mB\x1b[0;58;2;1;3;7mC\x1b[38;5;999mD";
  assert.deepEqual(screenStyles([line], 4).runs, [
    { row: 1, startCol: 1, endCol: 1, ...plain, foreground: 0, background: "#010307" },
    { row: 1, startCol: 2, endCol: 2, ...plain, foreground: "#ff0010", background: 231 },
    { row: 1, startCol: 3, endCol: 4, ...plain },
  ]);
});

test("ignores OSC, cursor markers and non-SGR controls, merges equal styles and clips to the viewport", () => {
  const line = "a\x1b]8;;https://hidden/\x1b[31m\x1b\\好\x1b]8;;\x07\x1b_pi:c\x1b\\\x1b[?25h\x1b[0mb\x9b7mcd";
  assert.deepEqual(screenStyles(["", line], 5).runs, [
    { row: 2, startCol: 1, endCol: 4, ...plain },
    { row: 2, startCol: 5, endCol: 5, ...plain, inverse: true },
  ]);
});

function assertLimited(result: { truncated: boolean }) {
  assert.equal(result.truncated, true);
  const json = JSON.stringify(result);
  assert.ok(Buffer.byteLength(json) <= 50 * 1024);
  assert.ok(json.split("\n").length <= 2_000);
}

test("bounds diff JSON including escaping, multibyte text and a single oversized row", () => {
  for (const body of ['"\\👩‍💻'.repeat(10).concat("\n").repeat(3000), "界".repeat(100_000)]) {
    const diff = diffScreens(screen, { ...screen, text: `first\n${body}omitted` });
    assertLimited(diff);
    assert.ok(Check(diffSchema, diff));
    assert.deepEqual(diff.changes[0], { row: 1, before: "ready", after: "first" });
    assert.doesNotMatch(JSON.stringify(diff), /omitted/);
  }
});

test("bounds style JSON even when a single row has thousands of runs", () => {
  const pair = "\x1b[31ma\x1b[0mb";
  for (const lines of [[pair.repeat(50_000)], Array(3000).fill(pair)]) {
    const result = screenStyles(lines, 100_000);
    assertLimited(result);
    assert.ok(Check(stylesSchema, result));
    assert.ok(result.runs.length > 1);
  }
});
