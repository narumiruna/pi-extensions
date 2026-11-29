import assert from "node:assert/strict";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { test, vi } from "vitest";
import { type ActivityCardSnapshot, createActivityCard } from "../src/activity-card.js";

function fixture() {
  let snapshot: ActivityCardSnapshot | undefined = {
    jobId: "job_123",
    state: "running",
    rows: [
      { id: 1, kind: "text", text: "Read the test settings\nThe second line is hidden." },
      { id: 2, kind: "tool", name: "read", state: "completed" },
      { id: 3, kind: "text", text: "I found the widget tests.\nThe config is unchanged." },
      { id: 4, kind: "tool", name: "bash", state: "running", args: "$ npm test", result: "12 tests passed…" },
    ],
    runningTools: ["bash"],
  };
  let expanded = true;
  const rowExpansion = new Set([3, 4]);
  const theme = { fg: (_role: string, text: string) => text } as Theme;
  const toggleRow = vi.fn((id: number) => {
    if (!rowExpansion.delete(id)) rowExpansion.add(id);
  });
  const toggleCard = vi.fn(() => {
    expanded = !expanded;
  });
  const card = createActivityCard({
    getSnapshot: () => snapshot,
    theme,
    isExpanded: () => expanded,
    toggleCard,
    isRowExpanded: (id) => rowExpansion.has(id),
    toggleRow,
  });
  const render = (width = 80) => card.render(width).map(stripTerminalSequences);
  return {
    card,
    getSnapshot: () => snapshot,
    setSnapshot: (next: ActivityCardSnapshot | undefined) => {
      snapshot = next;
    },
    setExpanded: (value: boolean) => {
      expanded = value;
    },
    render,
    rowExpansion,
    theme,
    toggleCard,
    toggleRow,
  };
}

test.each([44, 80])("thin heading and mixed activity capture at %i columns", (width) => {
  const current = fixture();
  const heading = "─ ▾ Subagent · job_123 · running ";
  assert.deepEqual(current.render(width), [
    `${heading}${"─".repeat(width - visibleWidth(heading))}`,
    "  ▸ Read the test settings…",
    "  ▸ read · completed",
    "  ▾ I found the widget tests.",
    "      The config is unchanged.",
    "  ▾ bash · running",
    "      Arguments:",
    "      $ npm test",
    "      Partial result:",
    "      12 tests passed…",
  ]);
});

test("keeps the marker and state ahead of secondary content at narrow cell widths", () => {
  const current = fixture();
  current.setSnapshot({
    jobId: "job_界界👩‍💻界界",
    state: "timed_out",
    rows: [
      { id: 1, kind: "text", text: "漢字👩‍💻" },
      { id: 3, kind: "text", text: "漢字  \n\t  👩‍💻" },
      { id: 4, kind: "tool", name: "大きい道具", state: "interrupted", args: "漢字", result: "👩‍💻" },
    ],
    runningTools: ["工具", "read"],
  });
  for (const expanded of [false, true]) {
    current.setExpanded(expanded);
    for (let width = 0; width <= 80; width++) {
      const rows = current.render(width);
      assert.ok(
        rows.every((row) => visibleWidth(row) <= width),
        `width ${width}: ${JSON.stringify(rows)}`,
      );
      if (width === 0) assert.deepEqual(rows, [""]);
      else assert.ok(rows[0]?.includes(expanded ? "▾" : "▸"));
    }
  }
  assert.match(current.render(11)[0] ?? "", /^▾ timed_out$/u);
  assert.match(current.render(25)[0] ?? "", /Subagent · timed_out/u);
  assert.equal(current.render(80)[2], "  ▾ 漢字  ");
  assert.equal(current.render(80)[3], "            👩‍💻");
});

test("renders only the ten latest mixed rows and summarizes off-window running tools when collapsed", () => {
  const current = fixture();
  current.setSnapshot({
    jobId: "job_123",
    state: "running",
    rows: Array.from({ length: 12 }, (_, id) =>
      id % 2 === 0
        ? { id, kind: "text", text: `text ${id}` }
        : { id, kind: "tool", name: `tool ${id}`, state: "completed" },
    ),
    runningTools: ["old tool", "new tool"],
  });
  current.rowExpansion.clear();
  const expanded = current.render();
  assert.equal(expanded.length, 11);
  assert.match(expanded[1] ?? "", /text 2$/u);
  assert.match(expanded.at(-1) ?? "", /tool 11 · completed$/u);
  assert.doesNotMatch(expanded.join("\n"), /old tool|new tool/u);
  current.setExpanded(false);
  assert.match(current.render().join("\n"), /running · old tool, new tool/u);
  assert.equal(current.render().length, 1);
});

test("sanitizes bound display data without changing snapshots; replaces live partial results in place", () => {
  const current = fixture();
  const jobId = "jo\u001b]2;HIDDEN OSC\u0007b_\u202e123";
  const text = "\u009b31mFirst\u009b0m\n Second \u001bP HIDDEN DCS\u001b\\ line";
  const snapshot: ActivityCardSnapshot = {
    jobId,
    state: "running",
    rows: [
      { id: 3, kind: "text", text, truncated: true },
      {
        id: 4,
        kind: "tool",
        name: "to\u001b[31mol\u001b[0m",
        state: "running",
        args: " \t arg\u202e",
        result: "partial result body",
      },
      { id: 5, kind: "tool", name: "empty", state: "interrupted" },
    ],
    runningTools: ["to\u001b[31mol\u001b[0m"],
  };
  current.setSnapshot(snapshot);
  current.rowExpansion.add(5);
  const before = JSON.stringify(snapshot);
  const lines = current.render().join("\n");
  assert.match(lines, /job_123 · running/u);
  assert.match(lines, /▾ First\n {7}Second {2}line\n {6}\[truncated\]/u);
  assert.match(lines, /▾ tool · running\n {6}Arguments:\n {11}arg\n {6}Partial result:\n {6}partial result body/u);
  assert.match(lines, /▾ empty · interrupted$/u);
  assert.doesNotMatch(lines, /HIDDEN|\p{Bidi_Control}/u);
  assert.equal(lines.includes("\u001b"), false);
  assert.equal(lines.includes("\u009b"), false);
  assert.equal(JSON.stringify(snapshot), before);
  current.setSnapshot({
    ...snapshot,
    state: "failed",
    rows: snapshot.rows.map((row) =>
      row.kind === "tool" && row.id === 4 ? { ...row, state: "failed", result: "final error" } : row,
    ),
  });
  current.card.invalidate();
  const final = current.render().join("\n");
  assert.match(final, /▾ tool · failed\n {6}Arguments:\n {11}arg\n {6}Result:\n {6}final error/u);
  assert.doesNotMatch(final, /partial result/iu);
});

test("draws current theme roles again after invalidation and removes an unavailable card", () => {
  const current = fixture();
  const fg = vi.spyOn(current.theme, "fg");
  try {
    current.render();
    assert.ok(fg.mock.calls.some(([role, text]) => role === "borderMuted" && text.startsWith("─")));
    fg.mockClear();
    current.card.invalidate();
    current.render();
    assert.ok(fg.mock.calls.some(([role, text]) => role === "accent" && text === "▾"));
    current.setSnapshot(undefined);
    assert.deepEqual(current.render(), []);
  } finally {
    fg.mockRestore();
  }
});

function mouse(type: TuiMouseEvent["type"], x: number, y: number, extra: Partial<TuiMouseEvent> = {}): TuiMouseEvent {
  return {
    type,
    button: "left",
    x,
    y,
    screenX: x + 1,
    screenY: y + 1,
    width: 80,
    height: 10,
    alt: false,
    ctrl: false,
    shift: false,
    ...extra,
  };
}

test("claims plain left gestures on disclosure markers only, never capture or focus", () => {
  const { card, render, toggleCard, toggleRow, setExpanded } = fixture();
  render();
  for (const event of [
    mouse("press", 4, 0),
    mouse("press", 5, 1),
    mouse("press", 6, 4),
    mouse("press", 2, 4),
    mouse("press", 2, 1, { button: "right" }),
    mouse("press", 2, 1, { shift: true }),
    mouse("wheel", 2, 1),
    mouse("click", 2, 1),
  ]) {
    assert.equal(card.handleMouse?.(event), undefined);
  }
  assert.equal(card.handleInput, undefined);
  assert.deepEqual(card.handleMouse?.(mouse("press", 2, 1)), { handled: true, render: false });
  assert.equal(card.handleMouse?.(mouse("release", 2, 1)), undefined);
  assert.deepEqual(card.handleMouse?.(mouse("click", 2, 1)), { handled: true, render: true });
  assert.deepEqual(toggleRow.mock.calls, [[1]]);
  assert.match(render()[2] ?? "", /The second line is hidden/u);
  assert.deepEqual(card.handleMouse?.(mouse("press", 2, 0)), { handled: true, render: false });
  assert.deepEqual(card.handleMouse?.(mouse("click", 2, 0)), { handled: true, render: true });
  assert.equal(toggleCard.mock.calls.length, 1);
  assert.equal(render().length, 1);
  setExpanded(true);
  assert.match(render()[2] ?? "", /The second line is hidden/u);
});

test("does not toggle an evicted, moved, invalidated, or resized disclosure", () => {
  const current = fixture();
  const original = current.getSnapshot();
  assert.ok(original);
  const { card, render, toggleRow } = current;
  render();
  card.handleMouse?.(mouse("press", 2, 1));
  current.setSnapshot({ ...original, rows: original.rows.slice(1) });
  assert.equal(card.handleMouse?.(mouse("click", 2, 1)), undefined);
  render();
  card.handleMouse?.(mouse("press", 2, 1));
  current.setSnapshot(original);
  render();
  assert.equal(card.handleMouse?.(mouse("click", 2, 1)), undefined);
  for (const invalidate of [() => card.invalidate(), () => render(44)]) {
    render();
    card.handleMouse?.(mouse("press", 2, 1));
    invalidate();
    assert.equal(card.handleMouse?.(mouse("click", 2, 1)), undefined);
  }
  assert.equal(toggleRow.mock.calls.length, 0);
});
