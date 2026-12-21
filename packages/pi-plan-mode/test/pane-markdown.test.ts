import assert from "node:assert/strict";
import { getMarkdownTheme, initTheme } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { test } from "vitest";
import { PaneMarkdown, paneRange } from "../src/pane-markdown.js";

test("measures the full Markdown width before reserving a track and caches the final layout", () => {
  initTheme("dark");
  const text = `# 草稿測試\n\n${"界".repeat(13)}\n\n- [ ] 確認 \`git status --short\``;
  const original = new Markdown(text, 0, 0, getMarkdownTheme());
  const full = original.render(26);
  const pane = new PaneMarkdown(text);
  const exact = pane.measure(26, full.length);
  assert.equal(exact.overflow, false);
  assert.deepEqual(exact.lines, full);
  const narrow = pane.measure(26, full.length - 1);
  assert.equal(narrow.overflow, true);
  assert.deepEqual(narrow.lines, original.render(25));
  assert.ok(narrow.lines.length > full.length);
  assert.equal(pane.measure(26, full.length - 1), narrow);
  assert.deepEqual(pane.measure(26, full.length + 1).lines, full);
});

test("counts only visible Markdown rows and never shows a partial range", () => {
  assert.equal(paneRange(0, 10, 23, 24), "1–10 / 23");
  assert.equal(paneRange(5, 10, 23, 24), "6–15 / 23");
  assert.equal(paneRange(13, 10, 23, 24), "14–23 / 23");
  assert.equal(paneRange(-2, 10, 23, 24), "1–8 / 23");
  assert.equal(paneRange(13, 10, 23, 8), "14–23/23");
  assert.equal(paneRange(13, 10, 23, 7), "");
  assert.equal(paneRange(0, 0, 0, 0), "");
});
