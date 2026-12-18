import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createCustomSelectorHarness, createMockContext, createMockPi } from "../../../test/support.js";
import stt from "../src/index.js";

function setup(mode = "tui") {
  const mock = createMockPi();
  stt(mock.pi);
  let overlay: ReturnType<typeof createCustomSelectorHarness>;
  const custom = vi.fn(async (factory: unknown, options: { overlay?: boolean }) => {
    expect(options.overlay).toBe(true);
    overlay = createCustomSelectorHarness(factory);
    return overlay.resultPromise.finally(() => overlay.dispose());
  });
  const editor = createMockContext({ mode, editorText: "Draft: ", custom });
  const command = (args = "") => Promise.resolve(mock.commands.get("stt")?.handler(args, editor.ctx));
  const shortcut = () => Promise.resolve(mock.shortcuts.get("alt+m")?.handler(editor.ctx));
  const shutdown = () => Promise.resolve(mock.events.get("session_shutdown")?.[0]({}, editor.ctx));
  return {
    mock,
    editor,
    custom,
    command,
    shortcut,
    shutdown,
    get overlay() {
      return overlay;
    },
  };
}

afterEach(() => vi.unstubAllEnvs());

test.each(["rpc", "json", "print"])("rejects %s without touching the microphone", async (mode) => {
  const f = setup(mode);
  await expect(f.command()).rejects.toThrow(/interactive/);
  expect(f.custom).not.toHaveBeenCalled();
});

test("rejects arguments and checks the model before recording", async () => {
  const f = setup();
  await expect(f.command("anything")).rejects.toThrow(/Usage/);
  await f.command();
  expect(f.editor.notifications[0].message).toContain("model.bin");
  expect(f.custom).not.toHaveBeenCalled();
  expect(f.mock.tools).toEqual([]);
});

const microphone = `
  if (!process.argv.includes("16000") || !process.argv.includes("wav")) process.exit(1);
  process.stdin.once("data", (data) => {
    if (data.toString() !== "q") process.exit(2);
    process.stdout.write(Buffer.alloc(6400, 123));
  });`;
const whisper = `
  const args = process.argv;
  if (args[args.indexOf("-l") + 1] !== "auto" || args[args.indexOf("-f") + 1] !== "-") process.exit(1);
  if (args[args.indexOf("-m") + 1] !== process.env.PI_CODING_AGENT_DIR + "/pi-stt/model.bin") process.exit(2);
  if (args[args.indexOf("-of") + 1] !== "stdout" || !args.includes("-nt")) process.exit(3);
  const audio = require("node:fs").readFileSync(0);
  if (!audio.equals(Buffer.alloc(6400, 123))) process.exit(4);
  process.stdout.write("  測試\\nPi\\r\\n");`;

function fixture(recorder = microphone, recognizer = whisper) {
  const root = mkdtempSync(join(process.env.PI_CODING_AGENT_DIR ?? tmpdir(), "voice test-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", root);
  vi.stubEnv("PATH", root);
  mkdirSync(join(root, "pi-stt"));
  writeFileSync(join(root, "pi-stt", "model.bin"), "model");
  function executable(name: string, body: string) {
    writeFileSync(join(root, name), `#!${process.execPath}\n${body}`, { mode: 0o700 });
  }
  if (recorder) executable("ffmpeg", recorder);
  if (recognizer) executable("whisper-cli", recognizer);
  return setup();
}

describe.runIf(process.platform === "linux" || process.platform === "darwin")("dictation", () => {
  test.each(["\r", "\x1bm"])("stops on %j and pastes once without submitting", async (key) => {
    const f = fixture();
    const running = f.shortcut();
    await f.command();
    expect(f.custom).toHaveBeenCalledTimes(1);
    expect(f.overlay.render().join("")).toContain("Recording");
    f.overlay.invalidate();
    for (const width of [0, 1, 12, 60]) {
      for (const line of f.overlay.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
    f.overlay.handleInput(key);
    f.overlay.handleInput(key);
    await running;
    expect(f.editor.notifications).toEqual([]);
    expect(f.editor.pastedEditorTexts).toEqual(["測試 Pi"]);
    expect(f.editor.editorText).toBe("Draft: 測試 Pi");
    expect(f.mock.sentUserMessages).toEqual([]);
  });

  test("Escape discards a recording and releases the shortcut for another attempt", async () => {
    const f = fixture();
    const running = f.command();
    f.overlay.handleInput("\x1b");
    await running;
    expect(f.editor.editorText).toBe("Draft: ");
    const retry = f.shortcut();
    f.overlay.handleInput("\r");
    await retry;
    expect(f.editor.pastedEditorTexts).toEqual(["測試 Pi"]);
    expect(f.editor.notifications).toEqual([]);
  });

  test("shutdown stops an active recording and is idempotent", async () => {
    const f = fixture();
    const running = f.shortcut();
    await f.shutdown();
    await f.shutdown();
    await running;
    expect(f.editor.notifications).toEqual([]);
    expect(f.editor.editorText).toBe("Draft: ");
  });

  test.each(["cancel", "dispose", "shutdown"])("%s stops transcription without a late paste", async (action) => {
    const f = fixture("process.stdout.write(Buffer.alloc(6400));", 'setTimeout(() => console.log("late"), 2000);');
    const running = f.command();
    await vi.waitFor(() => expect(f.overlay.render().join("")).toContain("Transcribing"));
    if (action === "cancel") f.overlay.handleInput("\x1b");
    if (action === "dispose") f.overlay.dispose();
    if (action === "shutdown") await f.shutdown();
    await running;
    await f.shutdown();
    expect(f.editor.editorText).toBe("Draft: ");
    expect(f.editor.notifications).toEqual([]);
  });

  test.each([
    ["", whisper, "Install ffmpeg"],
    ["process.exit(1)", whisper, "Recording failed"],
    [microphone, "", "Install whisper-cli"],
    [microphone, 'console.error("private"); process.exit(1)', "Transcription failed"],
    ['process.stdout.write("header only")', "", "No speech"],
    [microphone, "process.stdin.resume()", "No speech"],
    [microphone, 'process.stdin.resume(); console.log("[BLANK_AUDIO]")', "No speech"],
  ])("leaves the draft intact on $2 (#%#)", async (recorder, recognizer, message) => {
    const f = fixture(recorder, recognizer);
    const running = f.command();
    if (recorder === microphone) f.overlay.handleInput("\r");
    await running;
    expect(f.editor.notifications).toHaveLength(1);
    expect(f.editor.notifications[0].message).toContain(message);
    expect(f.editor.notifications[0].message).not.toContain("private");
    expect(f.editor.editorText).toBe("Draft: ");
  });
});
