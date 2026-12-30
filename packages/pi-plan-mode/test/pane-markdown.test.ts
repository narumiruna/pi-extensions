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

test.each([
  { name: "neighbors change", second: "## Steps\n\n- Begin\n- Shared\n- Finish", target: "Shared" },
  { name: "paragraph is deleted", second: "## Steps\n\n- Start\n- End", target: "Steps" },
  { name: "subsection is deleted", second: "No remaining steps.", target: "Second" },
])("a repeated subsection follows its enclosing heading when the $name", ({ second, target }) => {
  initTheme("dark");
  const steps = "## Steps\n\n- Start\n- Shared\n- End";
  const draft = (body: string) => `# First\n\n${steps}\n\n# Second\n\n${body}\n\n${"- Footer\n".repeat(22)}`;
  const before = new PaneMarkdown(draft(steps));
  const original = before.measure(33, 4).lines.map(stripTerminalSequences);
  const row = original.findLastIndex((line) => line.includes("Shared"));
  assert.equal(row, 14);
  const position = before.positionAt(row, 4);
  assert.ok(position);
  const revised = new PaneMarkdown(draft(second));
  const lines = revised.measure(33, 4).lines.map(stripTerminalSequences);
  const section = lines.findIndex((line) => line.includes("Second"));
  assert.ok(section >= 0);
  const expected = lines.findIndex((line, i) => i >= section && line.includes(target));
  assert.ok(expected >= section);
  assert.equal(revised.rowOf(position), expected);
});

test("the same title at different heading levels does not erase an enclosing section", () => {
  initTheme("dark");
  const list = "- Start\n- Shared\n- End";
  const draft = (first: string) => `# First\n\n## Steps\n\n${first}\n\n# Steps\n\n${list}`;
  const before = new PaneMarkdown(draft(list));
  const row = before.measure(32, 4).lines.findIndex((line) => line.includes("Shared"));
  const position = before.positionAt(row, 4);
  assert.ok(position);
  const after = new PaneMarkdown(draft("- Start\n- End"));
  const lines = after.measure(32, 4).lines.map(stripTerminalSequences);
  const heading = lines.findIndex((line) => line.includes("Steps"));
  assert.ok(heading > 0);
  assert.equal(after.rowOf(position), heading);
});

const repeatedSteps = "- Start\n- Shared\n- End";
const firstSteps = "- Open\n- Shared\n- Close";
const intro = "Intro one.\n\nIntro two.\n\nIntro three.\n\n";
const twoSections = (first: string, second: string) => `## First\n\n${first}\n\n## Second\n\n${second}`;
const titled = (title: string, first: string, second: string) => `# ${title}\n\n${twoSections(first, second)}`;

test.each([
  {
    name: "renamed title and inserted introduction",
    before: titled("Draft", firstSteps, repeatedSteps),
    after: titled(`Final\n\n${intro.trimEnd()}`, firstSteps, repeatedSteps),
    target: "Shared",
  },
  {
    name: "a plain paragraph identical to a later heading",
    before: twoSections(repeatedSteps, repeatedSteps),
    after: twoSections(`Second\n\n${repeatedSteps}`, "- Begin\n- Shared\n- Finish"),
    target: "Shared",
  },
  {
    name: "a title change and identical nested headings",
    before: titled("Draft", `### Steps\n\n${repeatedSteps}`, `### Steps\n\n${repeatedSteps}`),
    after: titled("Final", `${intro}### Steps\n\n${repeatedSteps}`, `### Steps\n\n${repeatedSteps}`),
    target: "Shared",
  },
  {
    name: "a title change and deletion of the second copy",
    before: titled("Draft", repeatedSteps, repeatedSteps),
    after: titled("Final", intro + repeatedSteps, "- Start\n- End"),
    target: "Second",
  },
  {
    name: "a removed subsection whose name is not unique in the old draft",
    before: twoSections(`### Steps\n\n${repeatedSteps}`, `### Steps\n\n${repeatedSteps}`),
    after: twoSections(`${intro}### Steps\n\n${repeatedSteps}`, "No steps."),
    target: "Second",
  },
  {
    name: "a title rename where the old subsection becomes ambiguous",
    before: titled("Draft", firstSteps, repeatedSteps),
    after: `# Final\n\n## Second\n\n${repeatedSteps}\n\n# Other\n\n${twoSections(firstSteps, repeatedSteps)}`,
    target: "First",
  },
  {
    name: "a title change without supporting neighbor text",
    before: titled("Draft", firstSteps, repeatedSteps),
    after: titled("Final", intro + firstSteps, "- Begin\n- Shared\n- Finish"),
    target: "Second",
  },
  {
    name: "an exact section that survives without its original copy",
    before: titled("Draft", firstSteps, repeatedSteps),
    after: `# Other\n\n## Second\n\n${repeatedSteps}\n\n${titled("Draft", firstSteps, "- Start\n- End")}`,
    target: "Second",
  },
  {
    name: "code and quoted text identical to a later heading",
    before: twoSections(repeatedSteps, repeatedSteps),
    after: twoSections(`\`\`\`\nSecond\n\`\`\`\n\n> ## Second\n\n${repeatedSteps}`, "- Begin\n- Shared\n- Finish"),
    target: "Shared",
  },
])("anchors repeated paragraphs after $name", ({ before, after, target }) => {
  initTheme("dark");
  for (const width of [32, 53]) {
    const footer = `\n\n${"- Footer\n".repeat(22)}`;
    const original = new PaneMarkdown(before + footer);
    const previous = original.measure(width + 1, 4).lines.map(stripTerminalSequences);
    const row = previous.findLastIndex((line) => line.includes("Shared"));
    const position = original.positionAt(row, 4);
    assert.ok(position);
    const revised = new PaneMarkdown(after + footer);
    const { lines } = revised.measure(width + 1, 4);
    const expected = lines.findLastIndex((line) => stripTerminalSequences(line).includes(target));
    assert.ok(expected >= 0);
    assert.equal(revised.rowOf(position), expected, `width ${width}`);
    assert.deepEqual(lines, new Markdown(after + footer, 0, 0, getMarkdownTheme()).render(width));
  }
});

test("a removed copy within the same section needs more evidence than a shared heading", () => {
  initTheme("dark");
  const first = "## Steps\n\n- Open\n- Shared\n- Close";
  const before = new PaneMarkdown(`${first}\n${repeatedSteps}`);
  const original = before.measure(32, 4).lines.map(stripTerminalSequences);
  const row = original.findLastIndex((line) => line.includes("Shared"));
  const position = before.positionAt(row, 4);
  assert.ok(position);
  const revised = new PaneMarkdown(first);
  revised.measure(32, 4);
  assert.equal(revised.rowOf(position), 0);
});

test("heading fallback ignores same-named prose and wrapped heading text survives reflow", () => {
  initTheme("dark");
  const heading = "Important steps for the second phase of the migration";
  const text = (body: string) => `# Draft\n\n${heading}\n\n## **${heading}**\n\n${body}\n\n${"- Footer\n".repeat(24)}`;
  const before = new PaneMarkdown(text("Checklist item"));
  const lines = before.measure(32, 4).lines.map(stripTerminalSequences);
  const originalRow = lines.findIndex((line) => line.includes("Checklist item"));
  const position = before.positionAt(originalRow, 4);
  assert.ok(position);
  const after = new PaneMarkdown(text("No items left"));
  const next = after.measure(45, 4).lines.map(stripTerminalSequences);
  const row = next.findLastIndex((line) => line.includes("Important steps"));
  assert.ok(row > next.findIndex((line) => line.includes("Important steps")));
  assert.equal(after.rowOf(position), row);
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
