import assert from "node:assert/strict";
import { Check } from "typebox/value";
import { test } from "vitest";
import { outputSchema, type Snapshot, toolResult } from "./output.js";

const header = "Pi 240x100 | idle | cursor hidden | fullscreen | pending replies: 0";
const screen: Snapshot = {
  kind: "screen",
  cols: 240,
  rows: 100,
  status: "idle",
  cursor: null,
  tuiMode: "fullscreen",
  pendingReplies: 0,
  header,
  text: "",
};

for (const [limit, body] of [
  ["UTF-8 bytes", "👩‍💻".repeat(110).concat("\n").repeat(80)],
  ["JSON escaping", '"\\'.repeat(200).concat("\n").repeat(100)],
  ["lines", "row\n".repeat(2_001)],
]) {
  test(`truncates both screen representations at whole rows for ${limit}`, () => {
    const result = toolResult({ ...screen, text: `${body}omitted` });
    assert.ok("structuredContent" in result);
    const data = result.structuredContent;
    assert.ok(Check(outputSchema, data));
    assert.equal(data.kind, "screen");
    assert.equal(data.truncated, true);
    assert.ok(data.text.length > 0 && body.startsWith(`${data.text}\n`));
    assert.ok(Buffer.byteLength(JSON.stringify(data)) <= 50 * 1024);
    const text = result.content[0].text;
    assert.equal(text, `${header}\n${data.text}\n[Truncated. Resize to a smaller screen.]`);
    assert.ok(Buffer.byteLength(text) <= 50 * 1024);
    assert.ok(text.split("\n").length <= 2_000);
    assert.doesNotMatch(JSON.stringify(result), /omitted/);
  });
}
