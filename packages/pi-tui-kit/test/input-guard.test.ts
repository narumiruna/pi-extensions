import assert from "node:assert/strict";
import { test } from "vitest";
import { createPasteGuard } from "../src/input-guard.js";

const start = "\x1b[200~";
const end = "\x1b[201~";
const shortcut = "\x1b[17~";

test.each([
  { chunks: ["", " ", "\x1b[A", shortcut], expected: ["input", "input", "input", "input"] },
  { chunks: ["\x1b", "", shortcut], expected: ["prefix", "prefix", "input"] },
  { chunks: ["\x1b[20", "~", "\x1b[2", "x"], expected: ["prefix", "input", "prefix", "input"] },
  { chunks: [end, shortcut], expected: ["paste", "input"] },
  {
    chunks: [start, "", "\x1b", "\x03", end, shortcut],
    expected: ["paste", "paste", "paste", "paste", "paste", "input"],
  },
  { chunks: [`before${start}a${end}${start}b${end}after`, shortcut], expected: ["paste", "input"] },
  { chunks: [`${end}${start}`, shortcut, end, shortcut], expected: ["paste", "paste", "paste", "input"] },
  { chunks: [`${start}${end}\x1b[2`, "00~", end, shortcut], expected: ["paste", "paste", "paste", "input"] },
  { chunks: ["text\x1b[20", "1~", shortcut], expected: ["prefix", "paste", "input"] },
])("classifies $chunks in stream order", ({ chunks, expected }) => {
  assert.deepEqual(chunks.map(createPasteGuard()), expected);
});

test("every split of both markers protects the payload and releases the next key", () => {
  for (let opening = 1; opening < start.length; opening++) {
    for (let closing = 1; closing < end.length; closing++) {
      const guard = createPasteGuard();
      assert.equal(guard(start.slice(0, opening)), "prefix");
      assert.equal(guard(start.slice(opening)), "paste");
      assert.equal(guard(shortcut), "paste");
      assert.equal(guard(end.slice(0, closing)), "paste");
      assert.equal(guard(end.slice(closing)), "paste");
      assert.equal(guard(shortcut), "input");
    }
  }
});

test("bytewise markers and large multiline input do not leak between streams", () => {
  const first = createPasteGuard();
  for (const byte of start.slice(0, -1)) assert.equal(first(byte), "prefix");
  assert.equal(first("~"), "paste");
  assert.equal(first("  中文\n\t".repeat(200_000)), "paste");
  const second = createPasteGuard();
  assert.equal(second(shortcut), "input");
  assert.equal(second(start), "paste");
  for (const byte of end) assert.equal(first(byte), "paste");
  assert.equal(first(shortcut), "input");
  assert.equal(second(shortcut), "paste");
  assert.equal(createPasteGuard()(shortcut), "input");
});
