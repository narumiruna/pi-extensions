import assert from "node:assert/strict";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, stripTerminalSequences, TUI_KEYBINDINGS, visibleWidth } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import type { ActivityCardSnapshot } from "../src/activity-card.js";
import { type ActivityMenuOptions, showActivityMenu } from "../src/activity-menu.js";

const initial = {
  jobId: "job_123",
  state: "running",
  rows: [
    { id: 1, kind: "text", text: "First heading\nThe text detail" },
    { id: 2, kind: "tool", name: "read", state: "running", args: "file.txt", result: "first result" },
  ],
  runningTools: ["read"],
} satisfies ActivityCardSnapshot;

type HarnessOptions = NonNullable<Parameters<typeof createTuiHarness>[0]>;

function fixture(settings: HarnessOptions = {}) {
  const tui = createTuiHarness(settings);
  const ctx = { mode: "tui", hasUI: true, ui: { custom: vi.fn(tui.custom) } } as unknown as ExtensionCommandContext;
  const controller = new AbortController();
  let snapshot: ActivityCardSnapshot | undefined = initial;
  let current = true;
  const listeners = new Set<() => void>();
  const expanded = new Set<number>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const unsubscribe = vi.fn((listener: () => void) => listeners.delete(listener));
  const options: ActivityMenuOptions = {
    jobId: initial.jobId,
    signal: controller.signal,
    isCurrent: () => current,
    getSnapshot: vi.fn(() => snapshot),
    isRowExpanded: (id) => expanded.has(id),
    toggleRow: vi.fn((id: number) => {
      if (!expanded.delete(id)) expanded.add(id);
      notify();
    }),
    subscribe: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => unsubscribe(listener);
    }),
  };
  const open = async () => {
    const completion = showActivityMenu(ctx, options);
    await tui.waitForOpen();
    tui.render();
    return { completion };
  };
  return {
    tui,
    ctx,
    options,
    open,
    controller,
    expanded,
    notify,
    listeners,
    unsubscribe,
    setSnapshot: (value: ActivityCardSnapshot | undefined, announce = true) => {
      snapshot = value;
      if (announce) notify();
    },
    loseOwner: () => {
      current = false;
    },
  };
}

const text = (lines: readonly string[]) => lines.map(stripTerminalSequences).join("\n");

test("uses configured selection and Back bindings, refreshing partial and terminal snapshots in place", async () => {
  const keybindings = new KeybindingsManager(TUI_KEYBINDINGS, {
    "tui.select.up": "k",
    "tui.select.down": "j",
    "tui.select.confirm": "y",
    "tui.select.cancel": "q",
  });
  const f = fixture({ keybindings });
  const { completion } = await f.open();
  try {
    const initialFrame = text(f.tui.render());
    assert.match(initialFrame, /→ ▸ First heading…/u);
    assert.match(initialFrame, /Activity[\s\S]*job_123 · running/u);
    assert.doesNotMatch(text(f.tui.press("tui.select.down")), /→ ▸ read/u);
    assert.match(text(f.tui.send("j")), /→ ▸ read · running/u);
    assert.match(
      text(f.tui.send("y")),
      /→ ▾ read · running[\s\S]*Arguments:[\s\S]*file.txt[\s\S]*Partial result:[\s\S]*first result/u,
    );
    assert.deepEqual(vi.mocked(f.options.toggleRow).mock.calls, [[2]]);

    const before = f.tui.requestRenderCount;
    const [message, tool] = initial.rows;
    assert.ok(message && tool?.kind === "tool");
    f.setSnapshot({
      ...initial,
      state: "completed",
      rows: [message, { ...tool, state: "completed", result: "last result" }],
      runningTools: [],
    });
    assert.equal(f.tui.requestRenderCount, before + 1);
    const settledFrame = text(f.tui.render());
    assert.match(settledFrame, /job_123 · completed[\s\S]*→ ▾ read · completed[\s\S]*Result:[\s\S]*last result/u);
    assert.doesNotMatch(settledFrame, /Partial result|first result/u);
    assert.match(text(f.tui.send("k")), /→ ▸ First heading/u);
    f.tui.send("q");
    assert.equal(await completion, "back");
    assert.equal(f.unsubscribe.mock.calls.length, 1);
    assert.deepEqual([...f.expanded], [2]);
  } finally {
    f.tui.dispose();
  }
});

test("opens retained terminal and empty queued snapshots and Escape goes back", async () => {
  for (const state of ["completed", "queued"] as const) {
    const f = fixture();
    f.setSnapshot({ ...initial, state, rows: state === "queued" ? [] : initial.rows, runningTools: [] });
    f.expanded.add(1);
    const { completion } = await f.open();
    try {
      const frame = text(f.tui.render());
      assert.ok(frame.includes(state));
      if (state === "queued") assert.match(frame, /No activity yet\./u);
      else assert.match(frame, /→ ▾ First heading\n {6}The text detail/u);
      f.tui.press("tui.select.cancel");
      assert.equal(await completion, "back");
      assert.equal(f.unsubscribe.mock.calls.length, 1);
    } finally {
      f.tui.dispose();
    }
  }
});

test("Ctrl+C closes without toggling even when configured as confirm", async () => {
  const keybindings = new KeybindingsManager(TUI_KEYBINDINGS, {
    "tui.select.confirm": "ctrl+c",
    "tui.select.cancel": "q",
  });
  const f = fixture({ keybindings });
  const { completion } = await f.open();
  try {
    f.tui.press("ctrl+c");
    assert.equal(await completion, "close");
    assert.equal(vi.mocked(f.options.toggleRow).mock.calls.length, 0);
    assert.equal(f.unsubscribe.mock.calls.length, 1);
  } finally {
    f.tui.dispose();
  }
});

test("preserves selection by activity ID; if evicted, a racing confirm cannot toggle a different row", async () => {
  const f = fixture({ width: 35 });
  const { completion } = await f.open();
  try {
    f.tui.press("tui.select.down");
    const [, selected] = initial.rows;
    f.setSnapshot({ ...initial, rows: [selected, { id: 3, kind: "text", text: "new tail" }] });
    assert.match(text(f.tui.render()), /→ ▸ read · running/u);
    f.setSnapshot({ ...initial, rows: [{ id: 3, kind: "text", text: "new tail" }] });
    assert.match(text(f.tui.press("tui.select.confirm")), /→ ▸ new tail/u);
    assert.equal(vi.mocked(f.options.toggleRow).mock.calls.length, 0);
    assert.match(text(f.tui.press("tui.select.confirm")), /→ ▾ new tail/u);
    assert.deepEqual(vi.mocked(f.options.toggleRow).mock.calls, [[3]]);
    f.tui.press("tui.select.cancel");
    assert.equal(await completion, "back");
  } finally {
    f.tui.dispose();
  }
});

test("keeps focus visible under resize and pages through an expanded detail", async () => {
  const f = fixture({ width: 44, rows: 10 });
  f.setSnapshot({
    ...initial,
    rows: [
      {
        id: 1,
        kind: "text",
        text: `First heading\n${Array.from({ length: 10 }, (_, index) => `detail ${index}`).join("\n")}`,
      },
      initial.rows[1],
    ],
  });
  const { completion } = await f.open();
  try {
    let frame = f.tui.press("tui.select.confirm");
    assert.equal(frame.length, 7);
    assert.equal(frame[0], "─".repeat(44));
    assert.equal(frame.at(-1), "─".repeat(44));
    assert.match(text(frame), /→ ▾ First heading\n {6}detail 0/u);
    frame = f.tui.press("tui.select.pageDown");
    assert.match(text(frame), /Activity · job_123 · running[\s\S]*→ ▾ First heading[\s\S]*detail 5/u);
    assert.doesNotMatch(text(frame), /detail 0/u);
    const beforeBackPage = text(frame);
    frame = f.tui.press("tui.select.pageUp");
    assert.notEqual(text(frame), beforeBackPage);

    frame = f.tui.resize({ width: 3, rows: 4 });
    assert.equal(frame.length, 1);
    assert.ok(frame.every((line) => visibleWidth(line) <= 3));
    assert.doesNotMatch(text(frame), /─/u);
    assert.match(text(frame), /▾/u);
    assert.match(text(f.tui.press("tui.select.down")), /▸/u);
    f.tui.press("tui.select.cancel");
    assert.equal(await completion, "back");
  } finally {
    f.tui.dispose();
  }
});

test("uses the border role at normal height, omits rules below five rows, and renders at zero width", async () => {
  const fg = vi.fn((_role: string, line: string) => line);
  const f = fixture({ width: 44, theme: { fg, bold: (line) => line } });
  const frames: (readonly string[])[] = [];
  const custom: ExtensionCommandContext["ui"]["custom"] = (factory, options) =>
    f.tui.custom(async (tui, theme, keybindings, done) => {
      const component = await factory(tui, theme, keybindings, done);
      frames.push(component.render(0));
      component.invalidate();
      return component;
    }, options);
  f.setSnapshot({ ...initial, state: "queued", rows: [], runningTools: [] });
  const completion = showActivityMenu({ ...f.ctx, ui: { ...f.ctx.ui, custom } }, f.options);
  try {
    await f.tui.waitForOpen();
    assert.ok(frames[0]?.length);
    assert.ok(frames[0]?.every((line) => visibleWidth(line) === 0));
    const frame = f.tui.render();
    assert.equal(frame[0], "─".repeat(44));
    assert.equal(frame.at(-1), frame[0]);
    assert.ok(fg.mock.calls.some(([role, line]) => role === "border" && line === frame[0]));
    assert.doesNotMatch(text(f.tui.resize({ rows: 7 })), /─/u);
    f.tui.press("tui.select.cancel");
    assert.equal(await completion, "back");
  } finally {
    f.tui.dispose();
  }
});

test.each(["abort", "owner replacement", "snapshot eviction", "branch change", "disposal"])(
  "%s releases the listener and does not touch stale state",
  async (loss) => {
    const f = fixture();
    const { completion } = await f.open();
    try {
      const [listener] = f.listeners;
      assert.ok(listener);
      const before = f.tui.requestRenderCount;
      if (loss === "abort") f.controller.abort();
      else if (loss === "owner replacement") {
        f.loseOwner();
        f.notify();
      } else if (loss === "snapshot eviction") f.setSnapshot(undefined);
      else if (loss === "branch change") f.setSnapshot({ ...initial, jobId: "other-job" });
      else f.tui.dispose();
      assert.equal(await completion, "stale");
      assert.equal(f.listeners.size, 0);
      assert.equal(f.unsubscribe.mock.calls.length, 1);
      listener();
      f.tui.press("tui.select.confirm");
      assert.equal(f.tui.requestRenderCount, before);
      assert.equal(vi.mocked(f.options.toggleRow).mock.calls.length, 0);
    } finally {
      f.tui.dispose();
    }
  },
);

test.each(["rpc", "json", "print", "tui"] as const)(
  "%s without an interactive TUI never reads or mounts the view",
  async (mode) => {
    const f = fixture();
    const result = await showActivityMenu({ ...f.ctx, mode, hasUI: mode === "rpc" }, f.options);
    assert.equal(result, "back");
    assert.equal(vi.mocked(f.ctx.ui.custom).mock.calls.length, 0);
    assert.equal(vi.mocked(f.options.getSnapshot).mock.calls.length, 0);
    assert.equal(vi.mocked(f.options.subscribe).mock.calls.length, 0);
  },
);

test("does not mount when the job already became stale", async () => {
  const f = fixture();
  f.setSnapshot(undefined);
  assert.equal(await showActivityMenu(f.ctx, f.options), "stale");
  assert.equal(vi.mocked(f.ctx.ui.custom).mock.calls.length, 0);
});
