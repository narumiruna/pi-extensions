import assert from "node:assert/strict";
import { getMarkdownTheme, initTheme } from "@earendil-works/pi-coding-agent";
import { Markdown, stripTerminalSequences } from "@earendil-works/pi-tui";
import { test } from "vitest";
import { PaneMarkdown, paneRange } from "../src/pane-markdown.js";
import { configuredPlanPaneWidthRatio } from "../src/settings.js";
import { csvPlan, updatedCsvPlan } from "./plan-pane-support.js";

test.each([
  [80, 49],
  [100, 38],
  [120, 33],
])("the default plan reflows at %i columns with room for the track", (width, rows) => {
  initTheme("dark");
  const ratio = configuredPlanPaneWidthRatio({ thinkingLevel: "inherit" });
  const columns = Math.min(width - 49, Math.round((width - 1) * ratio));
  const before = new PaneMarkdown(csvPlan).measure(columns, 16);
  const after = new PaneMarkdown(updatedCsvPlan).measure(columns, 16);
  assert.equal(before.lines.length, rows);
  assert.equal(after.lines.length, rows + 3);
  const index = (lines: readonly string[]) =>
    lines.findIndex((line) => stripTerminalSequences(line).trim() === "Rollback");
  assert.equal(index(after.lines), index(before.lines) + 3);
});

test("matching uses the parent heading when repeated paragraphs have identical neighbors", () => {
  initTheme("dark");
  const section = (title: string) => `## ${title}\n\n- First\n- Shared\n- Last`;
  const before = new PaneMarkdown(section("Source"));
  before.measure(32, 4);
  const position = before.positionAt(3, 4);
  assert.ok(position);
  const after = new PaneMarkdown([section("Early"), section("Source"), section("Late")].join("\n\n"));
  assert.equal(after.rowOf(position), undefined);
  const { lines } = after.measure(32, 4);
  const matches = lines.flatMap((line, i) => (stripTerminalSequences(line).includes("Shared") ? [i] : []));
  assert.equal(matches.length, 3);
  assert.equal(after.rowOf(position), matches[1]);
});

test.each([
  { name: "different neighbors", first: "- Open\n- Shared\n- Close", second: "- Start\n- End" },
  { name: "identical neighbors", first: "- Start\n- Shared\n- End", second: "- Start\n- End" },
  { name: "changed neighbors", first: "- Start\n- Shared\n- End", second: "- Begin\n- Shared\n- Finish" },
])("a repeated paragraph stays in its section with $name", ({ first, second }) => {
  initTheme("dark");
  const prefix = `## First\n\n${first}\n\n## Second\n\n`;
  const before = new PaneMarkdown(`${prefix}- Start\n- Shared\n- End`);
  const oldLines = before.measure(32, 4).lines.map(stripTerminalSequences);
  const row = oldLines.findLastIndex((line) => line.includes("Shared"));
  const position = before.positionAt(row, 4);
  assert.ok(position);
  const revised = new PaneMarkdown(prefix + second);
  const lines = revised.measure(32, 4).lines.map(stripTerminalSequences);
  const heading = lines.findIndex((line) => line.includes("Second"));
  assert.ok(heading >= 0);
  const match = lines.findIndex((line, index) => index > heading && line.includes("Shared"));
  assert.equal(revised.rowOf(position), match === -1 ? heading : match);
});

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
