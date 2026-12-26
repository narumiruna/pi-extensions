import assert from "node:assert/strict";
import childProcess, { type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ExtensionCommandContext,
  ExtensionEditorComponent,
  initTheme,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, isFocusable, renderFakeCursor, visibleWidth } from "@earendil-works/pi-tui";
import { expect, test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { type EditorHandoff, runEditor } from "../src/index.js";
import { createTuiHarness } from "../src/testing/index.js";
import { createRendererHost } from "./fixtures/renderer-host.js";
import { rendererTheme } from "./fixtures/renderer-theme.js";

const longText = Array.from({ length: 30 }, (_, i) => `${i} 中🙂 क्षि`).join("\n");
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

for (const mode of ["regular", "fullscreen"] as const) {
  for (const name of ["dark", "light"]) {
    test(`${mode} ${name}: Kit output matches Pi's extension editor including ANSI and cursor`, async (t) => {
      initTheme(name, false);
      // Read the same initialized theme Pi passes to a custom dialog, only in this reference test.
      const theme: Theme = Reflect.get(globalThis, Symbol.for("@earendil-works/pi-coding-agent:theme"));
      const f = createRendererHost(mode, theme, {
        width: 80,
        rows: 24,
        bindings:
          name === "light"
            ? { "tui.input.submit": "ctrl+t", "app.editor.external": "alt+e", "tui.select.cancel": "ctrl+q" }
            : {},
      });
      t.onTestFinished(f.stop);
      for (const prefill of [undefined, "Hello\n界🙂", longText]) {
        const title = prefill === longText ? "A long objective with a budget. ".repeat(3) : "Edit prompt";
        const native = new ExtensionEditorComponent(
          f.host,
          f.keys as never,
          title,
          prefill,
          () => {},
          () => {},
        );
        const result = runEditor(f.ctx, { title, prefill });
        await f.waitForOpen();
        const component = f.component;
        assert.ok(isFocusable(component));
        for (const focused of [true, false, true]) {
          native.focused = component.focused = focused;
          for (const width of [80, 120]) {
            const reference = native.render(width);
            expect(reference.join("")).toContain("\x1b[");
            expect(f.frame(width)).toEqual(reference);
          }
        }
        for (const data of ["\x1b[A", "\x0a", "x", "\x7f", paste(longText)]) {
          native.handleInput(data);
          f.send(data);
          expect(f.frame()).toEqual(native.render(80));
        }
        f.send(name === "light" ? "\x14" : "\r");
        expect(await result).toMatchObject({ kind: "submitted" });
      }
    });
  }
  test(`${mode}: wide graphemes remain editable between frames and after resize`, async (t) => {
    const f = createRendererHost(mode, rendererTheme(), { width: 80, rows: 24 });
    t.onTestFinished(f.stop);
    const result = runEditor(f.ctx, { title: "Prompt", prefill: "中🙂" });
    await f.waitForOpen();
    expect(f.frame(0).every((line) => visibleWidth(line) === 0)).toBe(true);
    f.frame(2);
    f.component.handleInput?.("क्षि");
    f.component.handleInput?.("\x1b[A");
    f.send("\x05");
    f.send(paste("\nक्षि🙂"));
    for (const width of [80, 4, 3, 2, 1, 80]) {
      f.resize(width, 7);
      expect(f.frame().length).toBeLessThanOrEqual(4);
      expect(f.frame().every((line) => visibleWidth(line) <= width)).toBe(true);
      const row = f.frame().findIndex((line) => line.includes(CURSOR_MARKER));
      expect(row, `cursor at width ${width}`).toBeGreaterThanOrEqual(0);
      const [start, end] = renderFakeCursor("CELL").split("CELL");
      expect(f.frame()[row]).toContain(CURSOR_MARKER + start);
      expect(f.frame()[row]).toContain(end);
      f.component.handleMouse?.({
        type: "click",
        button: "left",
        clickCount: 1,
        x: 0,
        y: row,
        screenX: 0,
        screenY: 0,
        width,
        height: f.frame().length,
        shift: false,
        alt: false,
        ctrl: false,
      });
      f.send("\x1b[A");
      f.send("\x1b[B");
    }
    f.send("\r");
    expect(await result).toEqual({ kind: "submitted", value: "中🙂क्षि\nक्षि🙂" });
  });
}

test.each([
  ["\r", { kind: "submitted", value: "" }],
  ["\x1b", { kind: "closed", reason: "back" }],
  ["\x03", { kind: "closed", reason: "close" }],
] as const)("empty draft, key %j", async (key, expected) => {
  const tui = createTuiHarness();
  const { ctx } = createMockContext({ mode: "tui", custom: tui.custom });
  const result = runEditor(ctx, { title: "Prompt" });
  await tui.waitForOpen();
  tui.send(key);
  expect(await result).toEqual(expected);
});

test("unsupported, stale and failed mounts do not expose the prompt", async () => {
  const custom = vi.fn(async () => {
    throw new Error("private draft");
  });
  const { ctx, notifications } = createMockContext({ mode: "tui", custom });
  const options = { title: "Prompt", prefill: "private draft" };
  for (const mode of ["rpc", "print", "json"])
    expect(await runEditor(createMockContext({ mode, custom }).ctx, options)).toEqual({ kind: "unsupported", mode });
  expect(await runEditor(createMockContext({ mode: "tui", hasUI: false, custom }).ctx, options)).toEqual({
    kind: "unsupported",
    mode: "tui",
  });
  expect(await runEditor(ctx, { ...options, signal: AbortSignal.abort() })).toEqual({ kind: "stale" });
  expect(custom).not.toHaveBeenCalled();
  expect(await runEditor(ctx, options)).toMatchObject({ kind: "error" });
  expect(JSON.stringify(notifications)).not.toContain("private draft");
});

test.each(["abort", "dispose", "stale"])("retired editor cannot submit: %s", async (method) => {
  const controller = new AbortController();
  const tui = createTuiHarness();
  let current = true;
  const result = runEditor(createMockContext({ mode: "tui", custom: tui.custom }).ctx, {
    title: "Draft",
    signal: controller.signal,
    isCurrent: () => current,
  });
  await tui.waitForOpen();
  if (method === "abort") controller.abort();
  else if (method === "dispose") tui.dispose();
  else current = false;
  tui.send("\r");
  expect(await result).toEqual({ kind: "stale" });
});

test("a bracketed paste or key release cannot invoke dialog actions", async (t) => {
  const f = createRendererHost("regular", rendererTheme(), { width: 80, rows: 24 });
  t.onTestFinished(f.stop);
  const stop = vi.spyOn(f.host, "stop");
  const result = runEditor(f.ctx, { title: "Prompt", externalEditorCommand: "missing-test-editor" });
  await f.waitForOpen();
  for (const data of ["\x1b[200~start", "\x07", "\x03", "\x1b", "end\x1b[201~", "\x1b[103;5:3u"]) f.send(data);
  expect(stop).not.toHaveBeenCalled();
  f.send("\r");
  expect(await result).toMatchObject({ kind: "submitted", value: expect.stringMatching(/^start.*end$/) });
});

test.for(["abort", "stale", "dispose", "quit", "invalidated", "replaced"])(
  "restore terminal ownership independently of a discarded external edit: %s",
  async (scenario, t) => {
    const f = createRendererHost("fullscreen", rendererTheme());
    t.onTestFinished(f.stop);
    const dir = mkdtempSync(join(tmpdir(), "kit-handoff-"));
    t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, "external.cjs");
    writeFileSync(
      script,
      `const file = process.argv[2];
      require("node:fs").writeFileSync(file, "late draft");
      process.once("message", () => process.exit(0));
      process.send(file);`,
    );
    const ready = Promise.withResolvers<{ child: ChildProcess; file: string }>();
    const { spawn } = childProcess;
    vi.spyOn(childProcess, "spawn").mockImplementationOnce((command, args, options) => {
      const child = spawn(command, args, { ...options, stdio: ["inherit", "inherit", "inherit", "ipc"] });
      child.once("message", (file: string) => ready.resolve({ child, file }));
      child.once("close", () => ready.reject(new Error("Editor closed before writing the draft")));
      return child;
    });
    const owner = new AbortController();
    const handoff: EditorHandoff = {};
    t.onTestFinished(async () => {
      owner.abort();
      await handoff.pending;
    });
    let current = true;
    const start = vi.spyOn(f.host, "start");
    const result = runEditor(f.ctx, {
      title: "Draft",
      prefill: "original",
      signal: owner.signal,
      isCurrent: () => current,
      handoff,
      externalEditorCommand: `"${process.execPath}" "${script}"`,
    });
    await f.waitForOpen();
    f.send("\x07");
    const pending = handoff.pending;
    expect(pending).toBeInstanceOf(Promise);
    const { child, file } = await ready.promise;
    expect(start).not.toHaveBeenCalled();
    if (scenario === "abort" || scenario === "quit") {
      if (scenario === "quit") handoff.retired = true;
      owner.abort();
    } else if (scenario === "dispose") f.close();
    else {
      if (scenario === "stale") current = false;
      if (scenario === "invalidated")
        Object.defineProperty(f.ctx, "hasUI", {
          get() {
            throw new Error("retired");
          },
        });
      if (scenario === "replaced") Object.defineProperty(f.ctx, "ui", { value: {} });
      child.send("exit");
    }
    await pending;
    expect(existsSync(file)).toBe(false);
    expect(handoff.pending).toBeUndefined();
    expect(await result).toEqual({ kind: "stale" });
    expect(f.editor.getValue()).toBe("main draft");
    if (["quit", "invalidated", "replaced"].includes(scenario)) expect(start).not.toHaveBeenCalled();
    else {
      expect(start).toHaveBeenCalledOnce();
      f.send("!");
      expect(f.editor.getValue()).toBe("main draft!");
    }
  },
);

test.for(["accept", "unchanged", "cancel", "undo", "fail", "abort"])(
  "external edit of multiple pastes: %s",
  async (scenario, t) => {
    const dir = mkdtempSync(join(tmpdir(), "kit-dialog-"));
    t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, "external.cjs");
    const original = `first\n${longText}\n${"b".repeat(1200)}`;
    writeFileSync(
      script,
      `const fs=require('node:fs');const path=process.argv[2];const before=fs.readFileSync(path,'utf8');
  if(before!==${JSON.stringify(original)} && before!==${JSON.stringify(`${original}!`)})process.exit(3);`,
    );
    appendFileSync(
      script,
      scenario === "fail"
        ? "process.exit(2)"
        : scenario === "abort"
          ? "setInterval(()=>{},500)"
          : scenario === "unchanged"
            ? ""
            : "fs.appendFileSync(path,'!')",
    );
    const f = createRendererHost("regular", rendererTheme(), {
      bindings: { "app.editor.external": "ctrl+t", "tui.editor.undo": "ctrl+u" },
    });
    t.onTestFinished(f.stop);
    const stop = vi.spyOn(f.host, "stop");
    const start = vi.spyOn(f.host, "start");
    const controller = new AbortController();
    const handoff: EditorHandoff = {};
    const result = runEditor(f.ctx as ExtensionCommandContext, {
      handoff,
      title: "Prompt",
      prefill: "first\n",
      externalEditorCommand: `"${process.execPath}" "${script}"`,
      signal: controller.signal,
    });
    await f.waitForOpen();
    f.send(paste(`${longText}\n`));
    f.send(paste("b".repeat(1200)));
    expect(f.frame().join("")).toContain("[paste #");
    f.component.handleInput?.("\x14");
    f.component.handleInput?.("\x14");
    expect(stop).toHaveBeenCalledTimes(1);
    if (scenario === "abort") {
      controller.abort();
      expect(await result).toEqual({ kind: "stale" });
      expect(start).toHaveBeenCalledOnce();
      f.send("!");
      expect(f.editor.getValue()).toBe("main draft!");
      return;
    }
    await handoff.pending;
    expect(start).toHaveBeenCalledTimes(1);
    expect(f.frame().join("").includes("unchanged")).toBe(scenario === "fail");
    if (scenario === "accept") {
      f.component.handleInput?.("\x14");
      await handoff.pending;
      expect(start).toHaveBeenCalledTimes(2);
      for (const width of [1, 2, 3]) expect(f.frame(width).every((line) => visibleWidth(line) <= width)).toBe(true);
    }
    if (scenario === "undo") f.send("\x15");
    f.send(scenario === "cancel" ? "\x1b" : "\r");
    expect(await result).toEqual(
      scenario === "cancel"
        ? { kind: "closed", reason: "back" }
        : { kind: "submitted", value: scenario === "accept" ? `${original}!!` : original },
    );
  },
);
