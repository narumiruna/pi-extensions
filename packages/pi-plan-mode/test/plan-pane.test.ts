import assert from "node:assert/strict";
import { type ExtensionContext, initTheme } from "@earendil-works/pi-coding-agent";
import { Input, stripTerminalSequences, Text, visibleWidth } from "@earendil-works/pi-tui";
import { test, vi } from "vitest";
import { createPlanPaneController } from "../src/plan-pane.js";
import { createPlanPaneHost, csvPlan, PANE_KEY, updatedCsvPlan } from "./plan-pane-support.js";
import { createMockContext } from "./support.js";

function setup(mode?: "regular" | "fullscreen", ratio?: number) {
  initTheme("dark");
  const terminal = createPlanPaneHost(mode);
  const ctx: ExtensionContext = createMockContext({ mode: "tui" }).ctx;
  ctx.ui.setWidget = terminal.setWidget;
  const pane = createPlanPaneController();
  const savedRatios: number[] = [];
  return {
    savedRatios,
    editor: terminal.editor,
    transcript: terminal.transcript,
    root: terminal.root,
    resize: terminal.resize,
    send: terminal.send,
    render: terminal.render,
    changeTheme: terminal.changeTheme,
    switchMode: terminal.switchMode,
    terminal,
    ctx,
    pane,
    frame: () => terminal.render().map(stripTerminalSequences),
    draft(text: string, side: "left" | "right" = "right") {
      pane.update(ctx, side, { kind: "draft", text }, ratio);
    },
    async set(side: "left" | "right" | "off", plan?: string) {
      const onResize = (next: number) => {
        ratio = next;
        savedRatios.push(next);
        pane.update(ctx, side, plan, ratio, onResize);
      };
      pane.update(ctx, side, plan, ratio, onResize);
      await Promise.resolve();
      return terminal.render().map(stripTerminalSequences);
    },
    stop() {
      pane.reset();
      terminal.stop();
    },
  };
}

function dividerColumn(frame: readonly string[]) {
  const index = frame[0]?.indexOf("│") ?? -1;
  return index + 1;
}

function mouse(f: ReturnType<typeof setup>, button: number, column: number, suffix = "M", row = 4) {
  f.send(`\u001b[<${button};${column};${row}${suffix}`);
}

async function readDraftAt(f: ReturnType<typeof setup>, row: number, text = csvPlan) {
  f.draft(text);
  await Promise.resolve();
  f.frame();
  for (let i = 0; i < row + 1; i++) mouse(f, 65, 70);
}

test.each(["left", "right"] as const)("the default %s split gives the conversation priority", async (side) => {
  const f = setup();
  try {
    for (const [width, chat, plan] of [
      [80, 48, 31],
      [100, 54, 45],
      [120, 65, 54],
    ] as const) {
      f.resize(width, 18);
      const frame = await f.set(side, csvPlan);
      const divider = dividerColumn(frame);
      const widths = [divider - 1, width - divider];
      assert.deepEqual(widths, side === "left" ? [plan, chat] : [chat, plan]);
    }
    assert.deepEqual(f.savedRatios, []);
  } finally {
    f.stop();
  }
});

test.each([
  { side: "right", ratio: 0.5 },
  { side: "left", ratio: 0.5 },
  { side: "right", ratio: undefined },
  { side: "left", ratio: undefined },
] as const)("draft edits keep the $side Rollback heading at 80×18 (ratio $ratio)", async ({ side, ratio }) => {
  const f = setup("fullscreen", ratio);
  try {
    f.resize(80, 18);
    f.draft(csvPlan, side);
    await Promise.resolve();
    assert.match(f.frame().at(-1) ?? "", /1–15 \/ 49/u);
    const history = f.transcript.scrollTop;
    for (let i = 0; i < 21; i++) mouse(f, 65, side === "left" ? 4 : 70);
    const before = f.frame();
    assert.match(before[0], /Rollback/u);
    assert.match(before.at(-1) ?? "", /20–36 \/ 49/u);
    f.draft(updatedCsvPlan, side);
    const after = f.frame();
    assert.match(after.at(-1) ?? "", /23–39 \/ 52/u);
    assert.match(after[0], /Rollback/u);
    assert.equal(f.terminal.host.getFocusedComponent(), f.editor);
    assert.equal(f.editor.getExpandedText(), "main draft");
    assert.equal(f.transcript.scrollTop, history);
    const renders = vi.spyOn(f.terminal.host, "requestRender");
    f.draft(updatedCsvPlan, side);
    assert.deepEqual(f.frame(), after);
    assert.equal(renders.mock.calls.length, 0);
  } finally {
    f.stop();
  }
});

test.each([
  { name: "blank row", row: 19, target: /Rollback/u, visibleAt: 1 },
  { name: "wrapped line", row: 23, target: /\brow\./u },
  { name: "wider reflow", row: 23, width: 120, target: /Stop at the first malformed row/u },
  { name: "edited paragraph", row: 24, target: /Rollback/u, replacement: updatedCsvPlan.replace("Delete", "Keep") },
  {
    name: "deleted section",
    row: 24,
    target: /Changes/u,
    replacement: updatedCsvPlan.replace(/## Rollback.*## Verification/su, "## Verification"),
  },
  {
    name: "repeated heading",
    row: 20,
    target: /Rollback/u,
    next: /Stop at the first/u,
    replacement: updatedCsvPlan.replace("## Goal", "## Rollback"),
  },
])("restores the reading position after a draft update: $name", async (scenario) => {
  const f = setup();
  try {
    f.resize(80, 18);
    await readDraftAt(f, scenario.row);
    f.resize(scenario.width ?? 80, 18);
    f.draft(scenario.replacement ?? updatedCsvPlan);
    const after = f.frame();
    assert.match(after[scenario.visibleAt ?? 0], scenario.target);
    assert.doesNotMatch(after.at(-1) ?? "", /\b1–15 \//u);
    if (scenario.next) assert.match(after[2], scenario.next);
  } finally {
    f.stop();
  }
});

test("a draft revision keeps the reader under the same nested heading through reflow and deletion", async () => {
  const f = setup();
  try {
    const steps = "## Details\n\n### Steps\n\n- Start\n- Shared\n- End";
    const draft = (intro: string, second: string) =>
      `# First\n\n${intro}${steps}\n\n# Second\n\n${second}\n\n${"- Footer\n".repeat(25)}`;
    f.resize(80, 18);
    await readDraftAt(f, 19, draft("", steps));
    assert.match(f.frame()[0], /Shared/u);
    f.resize(120, 18);
    const edited = steps.replace("Start", "Begin").replace("End", "Finish");
    f.draft(draft("New introduction.\n\n", edited));
    const kept = f.frame();
    assert.match(kept[0], /Shared/u);
    assert.match(kept[2], /Finish/u);
    f.draft(draft("New introduction.\n\n", edited.replace("- Shared\n", "")));
    const fallback = f.frame();
    assert.match(fallback[0], /Steps/u);
    assert.match(fallback[2], /Begin/u);
    assert.equal(f.terminal.host.getFocusedComponent(), f.editor);
  } finally {
    f.stop();
  }
});

test("a title rename and an introduction keep the second copy visible at the new width", async () => {
  const f = setup();
  try {
    const sections = "## First\n\n- Open\n- Shared\n- Close\n\n## Second\n\n- Start\n- Shared\n- End";
    const footer = `\n\n${"- Footer\n".repeat(22)}`;
    f.resize(80, 18);
    await readDraftAt(f, 13, `# Draft\n\n${sections}${footer}`);
    assert.match(f.frame()[0], /Shared/u);
    f.resize(120, 18);
    f.draft(`# Final\n\nIntro one.\n\nIntro two.\n\nIntro three.\n\n${sections}${footer}`);
    const revised = f.frame();
    assert.match(revised[0], /Shared/u);
    assert.match(revised[2], /End/u);
    assert.equal(f.terminal.host.getFocusedComponent(), f.editor);
  } finally {
    f.stop();
  }
});

test("inserting lines above a plain text paragraph keeps its visible line", async () => {
  const f = setup();
  try {
    const lines = Array.from({ length: 40 }, (_, i) => `Line ${i}`).join("\n");
    await readDraftAt(f, 11, lines);
    assert.match(f.frame()[0], /Line 10/u);
    f.draft(`New introduction\n${lines}`);
    assert.match(f.frame()[0], /Line 10/u);
  } finally {
    f.stop();
  }
});

test("a missing position with no surviving heading keeps the displayed row, clamped to the last page", async () => {
  const f = setup();
  try {
    await readDraftAt(f, 17);
    const replacement = (rows: number) => Array.from({ length: rows }, (_, i) => `- Line ${i}`).join("\n");
    f.draft(replacement(40));
    assert.match(f.frame().at(-1) ?? "", /17–33 \/ 40/u);
    f.draft(replacement(20));
    assert.match(f.frame().at(-1) ?? "", /4–20 \/ 20/u);
  } finally {
    f.stop();
  }
});

test("only the latest revision is positioned, after the scrollbar and resized width take effect", async () => {
  const f = setup();
  try {
    f.resize(80, 18);
    await readDraftAt(f, 20);
    assert.match(f.frame()[0], /Rollback/u);
    f.draft("Intermediate");
    f.resize(120, 18);
    f.draft(updatedCsvPlan);
    assert.match(f.frame()[0], /Rollback/u);
    f.draft(csvPlan);
    assert.match(f.frame()[0], /Rollback/u);
    f.resize(80, 18);
    f.draft(updatedCsvPlan);
    assert.match(f.frame()[0], /Rollback/u);
    mouse(f, 65, 70);
    assert.match(f.frame().at(-1) ?? "", /24–40 \/ 52/u);
    f.draft("Short plan");
    assert.doesNotMatch(f.frame().join("\n"), /┃|–\d+ \/ /u);
    f.draft(csvPlan);
    assert.match(f.frame()[0], /Plan draft/u);
  } finally {
    f.stop();
  }
});

test("a pending draft position cannot override a scroll, reopen, completion or new workflow", async () => {
  const f = setup();
  try {
    f.resize(80, 18);
    await readDraftAt(f, 20);
    f.draft(updatedCsvPlan);
    mouse(f, 65, 70);
    assert.match(f.frame().at(-1) ?? "", /21–37 \/ 52/u);
    f.draft(csvPlan);
    f.pane.toggle(f.ctx.sessionManager);
    f.pane.toggle(f.ctx.sessionManager);
    assert.match(f.frame()[0], /Plan draft/u);
    mouse(f, 65, 70);
    f.draft(updatedCsvPlan);
    assert.match((await f.set("right", updatedCsvPlan))[0], /Plan · Ready/u);
    await readDraftAt(f, 20);
    f.draft(updatedCsvPlan);
    f.pane.reset();
    f.draft(csvPlan);
    await Promise.resolve();
    assert.match(f.frame()[0], /Plan draft/u);
  } finally {
    f.stop();
  }
});

test.each([
  { side: "right", initial: 50, narrower: 65, min: 76, max: 49 },
  { side: "left", initial: 51, narrower: 36, min: 25, max: 52 },
] as const)("dragging the $side divider reflows the plan and respects both width limits", async (layout) => {
  const f = setup("fullscreen", 0.5);
  try {
    const plan = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen";
    const original = await f.set(layout.side, plan);
    assert.equal(dividerColumn(original), layout.initial);
    assert.match(original.join("\n"), /one two three four five six seven eight nine/u);

    mouse(f, 0, layout.initial);
    mouse(f, 32, layout.narrower);
    assert.equal(dividerColumn(f.frame()), layout.narrower, "the divider moves before release");
    assert.doesNotMatch(f.frame().join("\n"), /one two three four five six seven eight nine/u);
    mouse(f, 32, layout.side === "left" ? 1 : 100);
    assert.equal(dividerColumn(f.frame()), layout.min, "the pane keeps at least 24 columns");
    mouse(f, 32, layout.side === "left" ? 100 : 1);
    assert.equal(dividerColumn(f.frame()), layout.max, "the conversation keeps at least 48 columns");
    assert.deepEqual(f.savedRatios, []);
    mouse(f, 0, layout.max, "m");
    assert.deepEqual(f.savedRatios, [51 / 99]);
    mouse(f, 32, layout.narrower);
    assert.equal(dividerColumn(f.frame()), layout.max, "motion after release cannot resize");
    assert.equal(f.terminal.host.getFocusedComponent(), f.editor);
    f.send("\u001b[200~pasted\nline\u001b[201~");
    assert.equal(f.editor.getExpandedText(), "main draftpasted\nline");
    assert.ok(f.frame().every((row) => visibleWidth(row) <= 100));
  } finally {
    f.stop();
  }
});

test("terminal resize clamps the saved width without changing it or continuing an interrupted drag", async () => {
  const f = setup("fullscreen", 0.5);
  try {
    await f.set("right", "# First plan");
    mouse(f, 0, 50);
    mouse(f, 32, 56);
    mouse(f, 0, 56, "m");
    mouse(f, 0, 56);
    mouse(f, 32, 60);
    assert.equal(dividerColumn(f.frame()), 60);
    f.resize(100, 20);
    mouse(f, 32, 73);
    mouse(f, 0, 73, "m");
    assert.equal(dividerColumn(f.frame()), 56, "a row-only resize cancels the drag before the next paint");
    f.resize(140, 18);
    assert.equal(dividerColumn(f.frame()), 78, "a wider terminal scales the saved proportion");
    f.resize(100, 11);
    assert.equal(dividerColumn(f.frame()), 0);
    f.resize(79, 12);
    assert.equal(dividerColumn(f.frame()), 0);
    f.resize(80, 12);
    assert.equal(dividerColumn(f.frame()), 49);
    f.resize(100, 18);
    assert.equal(dividerColumn(f.frame()), 56);
    mouse(f, 32, 73);
    mouse(f, 0, 73, "m");
    assert.equal(dividerColumn(await f.set("right", "# Revised plan")), 56);
    assert.equal(dividerColumn(await f.set("off")), 0);
    assert.equal(dividerColumn(await f.set("right", "# Reopened")), 56);
    assert.equal(dividerColumn(await f.set("left", "# Other side")), 45);
    assert.deepEqual(f.savedRatios, [44 / 99]);
  } finally {
    f.stop();
  }
});

test("only a left-button press on the visible divider enables a resize", async () => {
  const f = setup("fullscreen", 0.5);
  try {
    await f.set("right", "# Plan");
    mouse(f, 1, 50);
    mouse(f, 33, 56);
    mouse(f, 1, 56, "m");
    mouse(f, 0, 60);
    mouse(f, 32, 50);
    mouse(f, 0, 50, "m");
    mouse(f, 0, 50);
    mouse(f, 0, 50, "m");
    mouse(f, 0, 50);
    mouse(f, 32, 56);
    mouse(f, 32, 50);
    mouse(f, 0, 50, "m");
    assert.equal(dividerColumn(f.frame()), 50);

    const input = new Input();
    const overlay = f.terminal.fullscreen.showOverlay(input, { width: 20, anchor: "top-right", offsetX: -40 });
    try {
      f.frame();
      mouse(f, 0, 50, "M", 1);
      mouse(f, 32, 56, "M", 1);
      mouse(f, 0, 56, "m", 1);
      f.send("z");
      assert.equal(input.getValue(), "z");
    } finally {
      overlay.hide();
    }
    assert.equal(dividerColumn(f.frame()), 50, "an overlay covering the divider gets the press");

    mouse(f, 0, 50);
    mouse(f, 32, 56);
    f.send("\u001b[O");
    mouse(f, 32, 60);
    mouse(f, 0, 60, "m");
    assert.equal(dividerColumn(f.frame()), 56, "focus loss ends the gesture even without release");
    assert.deepEqual(f.savedRatios, []);
    assert.equal(f.terminal.host.getFocusedComponent(), f.editor);
    mouse(f, 0, 56);
    mouse(f, 32, 60);
    mouse(f, 0, 60, "m");
    assert.equal(dividerColumn(f.frame()), 60, "a new press starts a new gesture");
    assert.deepEqual(f.savedRatios, [40 / 99]);
  } finally {
    f.stop();
  }
});

test("a replaced layout cannot receive further resize updates from its captured drag", async () => {
  const f = setup("fullscreen", 0.5);
  try {
    const setter = vi.spyOn(f.terminal.fullscreen, "setLayoutRoot");
    await f.set("right", "# Plan");
    const originalSplit = setter.mock.calls[0]?.[0];
    assert.ok(originalSplit);
    mouse(f, 0, 50);
    mouse(f, 32, 56);
    assert.equal(dividerColumn(f.frame()), 56);
    f.terminal.fullscreen.setLayoutRoot(new Text("Foreign layout", 0, 0));
    mouse(f, 32, 70);
    mouse(f, 0, 70, "m");
    assert.match(f.frame().join("\n"), /Foreign layout/u);
    f.terminal.fullscreen.setLayoutRoot(originalSplit);
    assert.equal(dividerColumn(f.frame()), 50, "a detached split discards its preview");
    assert.deepEqual(f.savedRatios, []);
    f.switchMode("regular");
    f.switchMode("fullscreen");
    await Promise.resolve();
    assert.equal(dividerColumn(f.frame()), 50, "a replacement renderer never inherits an interrupted drag");
  } finally {
    f.stop();
  }
});

test("fullscreen split reserves real columns and collapses below either resize threshold", async () => {
  const f = setup();
  try {
    const empty = await f.set("right");
    assert.doesNotMatch(empty.join("\n"), /│|No completed plan yet/u);
    const [first] = await f.set("right", "# Right pane");
    assert.match(first ?? "", /^history .*│Plan/u);
    assert.equal(first?.indexOf("│"), 54);
    assert.match(f.frame().join("\n"), /main draft/u);
    assert.match((await f.set("left", "# Left pane"))[0] ?? "", /^Plan .*│history/u);
    for (const [width, height, visible] of [
      [79, 18, false],
      [80, 11, false],
      [80, 12, true],
      [140, 30, true],
    ] as const) {
      f.resize(width, height);
      const frame = f.frame();
      assert.equal(
        frame.some((row) => row.includes("│")),
        visible,
      );
      assert.equal(
        frame.some((row) => row.includes("Left pane")),
        visible,
      );
      assert.ok(frame.every((row) => visibleWidth(row) <= width));
    }
    assert.doesNotMatch((await f.set("off")).join("\n"), /Left pane|│/u);
    assert.equal(f.transcript.scrollTop > 0, true);
  } finally {
    f.stop();
  }
});

test.each([
  { side: "left", divider: 51, resized: 45, planColumn: 10, chatColumn: 90 },
  { side: "right", divider: 50, resized: 56, planColumn: 90, chatColumn: 10 },
] as const)("the resized $side pane preserves editor, overlay and transcript input", async (layout) => {
  const f = setup("fullscreen", 0.5);
  const overlayInput = new Input();
  const overlay = f.terminal.fullscreen.showOverlay(overlayInput, { width: 20, anchor: "top-left" });
  try {
    const plan = Array.from({ length: 40 }, (_, index) => `\`plan line ${index}\``).join("\n\n");
    await f.set(layout.side, plan);
    assert.equal(f.terminal.host.getFocusedComponent(), overlayInput);
    f.send("z");
    assert.equal(overlayInput.getValue(), "z");
    overlay.hide();
    mouse(f, 0, layout.divider);
    mouse(f, 32, layout.resized);
    mouse(f, 0, layout.resized, "m");
    assert.equal(dividerColumn(f.frame()), layout.resized);
    assert.equal(f.terminal.host.getFocusedComponent(), f.editor);
    const pasted = "first line\nsecond line";
    f.send(`\u001b[200~${pasted}\u001b[201~`);
    assert.equal(f.editor.getExpandedText(), `main draft${pasted}`);
    const transcriptBefore = f.transcript.scrollTop;
    for (let index = 0; index < 20; index += 1) mouse(f, 73, layout.planColumn);
    assert.match(f.frame().join("\n"), /plan line 39/u);
    assert.equal(f.transcript.scrollTop, transcriptBefore, "pane wheel at bottom must not scroll chat");
    for (let index = 0; index < 20; index += 1) mouse(f, 72, layout.planColumn);
    assert.match(f.frame().join("\n"), /plan line 0/u);
    assert.equal(f.transcript.scrollTop, transcriptBefore, "pane wheel at top must not scroll chat");
    f.send("\u001b[5~");
    assert.ok(f.transcript.scrollTop < transcriptBefore);
    assert.match(f.frame().join("\n"), /plan line 0/u);
    const afterPage = f.transcript.scrollTop;
    mouse(f, 64, layout.chatColumn);
    assert.ok(f.transcript.scrollTop < afterPage);
    for (let index = 0; index < 6; index += 1) mouse(f, 65, layout.planColumn);
    assert.doesNotMatch(f.frame().join("\n"), /plan line 0\b/u);
    assert.match((await f.set(layout.side, "# Replaced plan")).join("\n"), /Replaced plan/u);
    assert.equal(f.editor.getExpandedText(), `main draft${pasted}`);
  } finally {
    overlay.hide();
    f.stop();
  }
});

test.each(["left", "right"] as const)(
  "%s indicators follow native scrolling without consuming short-plan space",
  async (side) => {
    const f = setup("fullscreen", 0.5);
    try {
      const column = side === "left" ? 4 : 90;
      const history = f.transcript.scrollTop;
      const rows = Array.from({ length: 23 }, (_, i) => `Row ${i + 1}`);
      const exact = [`${"界".repeat(24)}XY`, ...rows.slice(1, 16)].join("\n");
      const short = await f.set(side, exact);
      assert.match(short[2] ?? "", /界XY/u);
      assert.match(short.at(-1) ?? "", /Row 16/u);
      assert.doesNotMatch(short.join("\n"), /┃|–\d+ \/ /u);
      const overflow = await f.set(side, rows.join("\n"));
      assert.match(overflow[0] ?? "", /┃/u);
      assert.match(overflow.at(-2) ?? "", /Row 15/u);
      assert.match(overflow.at(-1) ?? "", /1–15 \/ 23/u);

      mouse(f, 65, column);
      const scrolled = f.terminal.fullscreen.getScreenLines().map(stripTerminalSequences);
      assert.match(scrolled.at(-1) ?? "", /1–16 \/ 23/u);
      mouse(f, 65, column, "M", 18);
      assert.match(f.frame().at(-1) ?? "", /1–17 \/ 23/u);
      for (let i = 0; i < 10; i++) mouse(f, 65, column);
      const last = f.frame();
      assert.match(last.at(-2) ?? "", /Row 23/u);
      assert.match(last.at(-2) ?? "", /┃/u);
      assert.match(last.at(-1) ?? "", /7–23 \/ 23/u);
      assert.equal(f.transcript.scrollTop, history);
      assert.equal(f.terminal.host.getFocusedComponent(), f.editor);
      assert.deepEqual(await f.set(side, exact), short);
    } finally {
      f.stop();
    }
  },
);

test("dragging the split divider remeasures wrapped rows and removes both indicators on exact fit", async () => {
  const f = setup("fullscreen", 0.5);
  try {
    const plan = Array.from({ length: 16 }, () => "界".repeat(25)).join("\n");
    assert.doesNotMatch((await f.set("right", plan)).join("\n"), /┃/u);
    mouse(f, 0, 50);
    mouse(f, 32, 51);
    assert.match(f.frame().at(-1) ?? "", /1–15 \/ 32/u);
    mouse(f, 32, 50);
    mouse(f, 0, 50, "m");
    assert.doesNotMatch(f.frame().join("\n"), /┃|–\d+ \/ /u);
  } finally {
    f.stop();
  }
});

test("empty or failed previews do not mount a pane and invalidate a pending mount", async () => {
  const f = setup();
  try {
    const setter = vi.spyOn(f.terminal.fullscreen, "setLayoutRoot");
    for (const preview of [
      undefined,
      { kind: "waiting" },
      { kind: "error", reason: "Cannot read the Markdown draft." },
      { kind: "draft", text: " \n\t" },
      { kind: "draft", text: "\u202e\u001b]0;Example\u0007" },
    ] as const) {
      f.pane.update(f.ctx, "right", "# Pending plan");
      f.pane.update(f.ctx, "right", preview);
      await Promise.resolve();
      assert.doesNotMatch(f.frame().join("\n"), /│|Pending plan|Cannot read/u);
    }
    assert.equal(setter.mock.calls.length, 0);
    assert.equal(dividerColumn(await f.set("right", "# Recovered")), 55);
  } finally {
    f.stop();
  }
});

test("manual hiding survives content and placement changes, but only toggles in a usable viewport", async () => {
  const f = setup("fullscreen", 0.5);
  const toggle = () => f.pane.toggle(f.ctx.sessionManager);
  try {
    assert.equal(dividerColumn(await f.set("right", "# First plan")), 50);
    mouse(f, 0, 50);
    mouse(f, 32, 56);
    mouse(f, 0, 56, "m");
    assert.equal(dividerColumn(f.frame()), 56);
    f.resize(79, 18);
    toggle();
    f.resize(100, 18);
    assert.equal(dividerColumn(f.frame()), 56, "a narrow viewport cannot change the preference");
    toggle();
    assert.equal(dividerColumn(f.frame()), 0);
    toggle();
    assert.equal(dividerColumn(f.frame()), 56, "manually reopening uses the saved proportion");
    toggle();
    assert.equal(dividerColumn(await f.set("left")), 0);
    assert.equal(dividerColumn(await f.set("off", "# Updated plan")), 0);
    toggle();
    assert.equal(dividerColumn(await f.set("left", "# Updated plan")), 0);
    f.switchMode("regular");
    toggle();
    f.switchMode("fullscreen");
    const foreign = new Text("Foreign layout", 0, 0);
    f.terminal.fullscreen.setLayoutRoot(foreign);
    toggle();
    assert.match(f.frame().join("\n"), /Foreign layout/u);
    f.terminal.fullscreen.setLayoutRoot(f.root);
    assert.equal(dividerColumn(f.frame()), 0, "ignored keys do not reopen the pane on a compatible renderer");
    toggle();
    assert.equal(dividerColumn(f.frame()), 45);
    assert.match(f.frame().join("\n"), /Updated plan/u);
    assert.equal(f.terminal.host.getFocusedComponent(), f.editor);
  } finally {
    f.stop();
  }
});

test("pane visibility requires a mounted layout and an exact, displayable completed plan", async () => {
  const f = setup();
  try {
    const plan = "# Current plan";
    const shows = () => f.pane.showsCompletedPlan(f.ctx.sessionManager, plan);
    f.pane.update(f.ctx, "right", { kind: "draft", text: plan });
    await Promise.resolve();
    assert.equal(shows(), false);
    f.pane.update(f.ctx, "left", plan);
    assert.equal(shows(), false, "mount is still pending");
    await Promise.resolve();
    assert.equal(shows(), true);
    const other: ExtensionContext = createMockContext({ mode: "tui" }).ctx;
    assert.equal(f.pane.showsCompletedPlan(other.sessionManager, plan), false);
    f.resize(100, 11);
    assert.equal(shows(), false, "the check uses the new size before repainting");
    f.resize(100, 12);
    assert.equal(shows(), true);
    f.pane.update(f.ctx, "left", "\u202e");
    assert.equal(f.pane.showsCompletedPlan(f.ctx.sessionManager, "\u202e"), false);
    f.pane.reset();
    assert.equal(shows(), false);
  } finally {
    f.stop();
  }
});

test("pane sanitizes Markdown without changing the passed plan and invalidates themed rows", async () => {
  const f = setup();
  try {
    f.resize(80, 18);
    const terminalSequence = "\u001b]0;NOT A WINDOW TITLE\u0007";
    const bidi = "\u202e";
    const plan = `# 計畫${bidi} ${terminalSequence}\n\n${"繁體中文 🧑‍💻 ".repeat(12)}\n\n- **Item**`;
    const frame = (await f.set("right", plan)).join("\n");
    assert.match(frame, /計畫/u);
    assert.match(frame, /繁體中文/u);
    assert.match(frame, /Item/u);
    assert.doesNotMatch(frame, /NOT A WINDOW TITLE|\u202e/u);
    assert.ok(plan.includes(terminalSequence));
    assert.ok(f.render().some((row) => row.includes("\u001b[31mPlan")));
    f.changeTheme();
    assert.ok(f.render().some((row) => row.includes("\u001b[32mPlan")));
  } finally {
    f.stop();
  }
});

test("pane follows native renderer replacements without switching renderer modes itself", async () => {
  const f = setup("regular");
  try {
    await f.set("right", "# First plan");
    assert.equal(f.terminal.host.mode, "regular");
    f.switchMode("fullscreen");
    assert.doesNotMatch(f.frame().join("\n"), /First plan/u);
    await Promise.resolve();
    assert.match(f.frame().join("\n"), /First plan/u);
    f.switchMode("regular");
    await f.set("right", "# New plan");
    assert.equal(f.terminal.host.mode, "regular");
    f.switchMode("fullscreen");
    await Promise.resolve();
    assert.match(f.frame().join("\n"), /New plan/u);
    assert.doesNotMatch(f.frame().join("\n"), /First plan/u);
  } finally {
    f.stop();
  }
});

test("incompatible and replaced roots are not overwritten during attachment or cleanup", async () => {
  const f = setup();
  try {
    const unsupported = new Text("Foreign layout", 0, 0);
    f.terminal.fullscreen.setLayoutRoot(unsupported);
    const setter = vi.spyOn(f.terminal.fullscreen, "setLayoutRoot");
    assert.match((await f.set("right", "# Plan")).join("\n"), /Foreign layout/u);
    assert.equal(setter.mock.calls.length, 0);
    await f.set("off");
    f.terminal.fullscreen.setLayoutRoot(f.root);
    assert.match((await f.set("right", "# Plan")).join("\n"), /│Plan/u);
    f.terminal.fullscreen.setLayoutRoot(unsupported);
    assert.match((await f.set("off")).join("\n"), /Foreign layout/u);
    assert.match(f.frame().join("\n"), /Foreign layout/u);
  } finally {
    f.stop();
  }
});

test("a layout change before the queued mount defers the plan until Main returns", async () => {
  const f = setup();
  try {
    const pending = f.set("right", "# Pending plan");
    f.terminal.fullscreen.setLayoutRoot(new Text("Other layout", 0, 0));
    assert.match((await pending).join("\n"), /Other layout/u);
    f.terminal.fullscreen.setLayoutRoot(f.root);
    f.frame();
    await Promise.resolve();
    assert.match(f.frame().join("\n"), /Pending plan/u);
  } finally {
    f.stop();
  }
});

test("failed attachment restores the original layout and is not retried every frame", async () => {
  const f = setup();
  try {
    const host = f.terminal.fullscreen;
    const setRoot = host.setLayoutRoot.bind(host);
    const setter = vi.spyOn(host, "setLayoutRoot").mockImplementationOnce((root) => {
      setRoot(root);
      throw new Error("incompatible layout setter");
    });
    assert.doesNotMatch((await f.set("right", "# Plan")).join("\n"), /│/u);
    f.frame();
    f.frame();
    await Promise.resolve();
    assert.equal(setter.mock.calls.length, 2);
    assert.equal(setter.mock.calls.at(-1)?.[0], f.root);
    f.pane.reset();
    f.pane.reset();
    assert.equal(setter.mock.calls.length, 2);
  } finally {
    f.stop();
  }
});

test.each(["rpc", "print", "json"] as const)("%s never initializes the pane widget", (mode) => {
  const context = createMockContext({ mode });
  const pane = createPlanPaneController();
  pane.update(context.ctx, "right", "# Plan");
  pane.reset();
  assert.equal(context.widgets.has(PANE_KEY), false);
});

test("widget disposal and session replacement invalidate queued mounts", async () => {
  const f = setup();
  const next = setup();
  try {
    const setter = vi.spyOn(f.terminal.fullscreen, "setLayoutRoot");
    f.pane.update(f.ctx, "right", "# Obsolete");
    f.terminal.setWidget(PANE_KEY, undefined);
    await Promise.resolve();
    assert.equal(setter.mock.calls.length, 0);
    f.pane.update(f.ctx, "right", "# Also obsolete");
    f.pane.update(next.ctx, "left", "# Current session");
    await Promise.resolve();
    assert.equal(setter.mock.calls.length, 0);
    assert.match(next.frame().join("\n"), /Current session/u);
    f.pane.reset();
    assert.doesNotMatch(next.frame().join("\n"), /Current session/u);
  } finally {
    f.stop();
    next.stop();
  }
});
