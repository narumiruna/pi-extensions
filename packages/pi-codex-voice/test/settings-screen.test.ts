import { stripVTControlCharacters } from "node:util";
import { type ExtensionCommandContext, initTheme } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, visibleWidth } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { beforeAll, expect, test, vi } from "vitest";
import { DEFAULT_SETTINGS, type VoiceSettings } from "../src/settings.js";
import { showVoiceSettings } from "../src/ui/settings-screen.js";

const luna = { provider: "openai-codex", id: "gpt-6-luna", reasoning: true, thinkingLevelMap: { minimal: null } };
const other = { provider: "vendor", id: "corrector", reasoning: false };
const enter = "tui.select.confirm";
const esc = "tui.select.cancel";
const down = "tui.select.down";
const up = "tui.select.up";

beforeAll(() => initTheme("dark", false));

function setup(initial: Partial<VoiceSettings> = {}, models = [luna, other], scope = models) {
  const controller = new AbortController();
  const fg = vi.fn((_role: string, text: string) => text);
  const tui = createTuiHarness({ theme: { fg, bold: (text) => text } });
  const confirm = vi.fn<ExtensionCommandContext["ui"]["confirm"]>().mockResolvedValue(true);
  const notify = vi.fn();
  const save = vi.fn<(settings: VoiceSettings) => Promise<void>>().mockResolvedValue(undefined);
  let atZeroWidth: readonly string[] = [];
  const custom: typeof tui.custom = (factory, options) =>
    tui.custom(async (...args) => {
      const component = await factory(...args);
      atZeroWidth = component.render(0);
      return component;
    }, options);
  const ctx = {
    mode: "tui",
    hasUI: true,
    ui: { custom, confirm, notify },
    modelRegistry: { getAvailable: () => models },
    scopedModels: scope.map((model) => ({ model })),
  } as unknown as ExtensionCommandContext;
  const done = showVoiceSettings(ctx, { ...DEFAULT_SETTINGS, ...initial }, save, controller.signal);
  const screen = () => stripVTControlCharacters(tui.render().join("\n"));
  const close = () => {
    tui.press(esc);
    return done;
  };
  return { tui, screen, zeroWidth: () => atZeroWidth, fg, confirm, notify, save, controller, ctx, done, close };
}

test("frames the native rows and retains the selected setting and mouse target across resizing", async () => {
  const { tui, screen, zeroWidth, fg, close, save } = setup({ prompt: "Keep\nemoji 🐈\x1b[2J" });
  await tui.waitForOpen();
  expect(zeroWidth().every((line) => visibleWidth(line) === 0)).toBe(true);
  expect(screen()).toMatch(
    /→ Post-processing\s+Off[\s\S]*Model\s+openai-codex\/gpt-6-luna[\s\S]*Thinking level\s+off[\s\S]*Context\s+Recent conversation[\s\S]*Prompt\s+Keep emoji 🐈/,
  );
  expect(tui.render().join("")).not.toContain("\x1b[2J");
  tui.press(down);
  tui.press(down);
  expect(tui.requestRenderCount).toBeGreaterThan(0);
  for (const width of [1, 3, 44, 100]) {
    for (const rows of [4, 7, 8, 24]) {
      tui.invalidate();
      const frame = tui.resize({ width, rows });
      expect(frame.length).toBeLessThanOrEqual(rows - 3);
      expect(frame.every((line) => visibleWidth(line) <= width)).toBe(true);
      if (width >= 44) expect(frame.join("\n")).toContain("→ Thinking level");
      if (rows >= 8) {
        expect(frame[0]).toBe("─".repeat(width));
        expect(frame.at(-1)).toBe(frame[0]);
        expect(fg).toHaveBeenCalledWith("border", frame[0]);
      }
    }
  }
  const compact = tui.resize({ rows: 4 });
  expect(compact).toHaveLength(1);
  tui.mouse({ type: "click", x: 1, y: 0 });
  await tui.waitForOpen();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ thinkingLevel: "low" }));
  expect(screen()).toMatch(/→ Thinking level\s+low/);
  await close();
});

test("requires informed consent to enable and change context, but disabling is immediate", async () => {
  const { tui, confirm, save, screen, close, controller } = setup();
  await tui.waitForOpen();
  confirm.mockResolvedValueOnce(false);
  tui.press(enter);
  await tui.waitForOpen();
  expect(save).not.toHaveBeenCalled();
  expect(screen()).toMatch(/→ Post-processing\s+Off/);
  const [, message, options] = confirm.mock.calls[0];
  for (const detail of [
    DEFAULT_SETTINGS.model,
    "prompt",
    "transcript",
    "directory name",
    "4 recent",
    "2,000",
    "sensitive",
    "quota",
  ]) {
    expect(message).toContain(detail);
  }
  expect(options?.signal).toBe(controller.signal);
  tui.send(" ");
  await tui.waitForOpen();
  expect(save).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, enabled: true });
  tui.press(up);
  tui.press(up);
  tui.press(enter);
  await tui.waitForOpen();
  expect(confirm.mock.calls.at(-1)?.[1]).toContain("No conversation or working directory name");
  expect(screen()).toMatch(/→ Context\s+None/);
  tui.press(down);
  tui.press(down);
  tui.press(enter);
  await tui.waitForOpen();
  expect(confirm).toHaveBeenCalledTimes(3);
  expect(save).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, context: "none" });
  await close();
});

test("requires an explicit available model before enabling and confirms the new provider and supported level together", async () => {
  const { tui, screen, confirm, save, close } = setup({ thinkingLevel: "high" }, [luna, other], [other]);
  await tui.waitForOpen();
  expect(screen()).toMatch(/Model\s+Unavailable/);
  tui.press(enter);
  await tui.waitForOpen();
  expect(screen()).toContain("corrector [vendor]");
  expect(screen()).not.toContain(luna.id);
  tui.press(esc);
  await tui.resultPromise;
  await tui.waitForOpen();
  expect(screen()).toContain("→ Post-processing");
  expect(save).not.toHaveBeenCalled();
  tui.press(enter);
  await tui.waitForOpen();
  tui.press(enter);
  await tui.waitForOpen();
  expect(confirm.mock.calls[0][1]).toMatch(/high is unavailable. Use off[\s\S]*vendor\/corrector/);
  expect(save).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, enabled: true, model: "vendor/corrector" });
  await close();
});

test("declining a provider change preserves the model and its level; accepting saves both atomically", async () => {
  const { tui, screen, confirm, save, close } = setup({ thinkingLevel: "high" });
  await tui.waitForOpen();
  tui.press(down);
  confirm.mockResolvedValueOnce(false);
  for (const accept of [false, true]) {
    tui.press(enter);
    await tui.waitForOpen();
    tui.type("corrector");
    tui.press(enter);
    await tui.waitForOpen();
    expect(confirm.mock.calls.at(-1)?.[1]).toContain("vendor/corrector");
    if (!accept) {
      expect(save).not.toHaveBeenCalled();
      expect(screen()).toMatch(/→ Model\s+openai-codex\/gpt-6-luna\s+Thinking level\s+high/);
    }
  }
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...DEFAULT_SETTINGS, model: "vendor/corrector" });
  tui.press(down);
  expect(screen()).toContain("Supported levels: off.");
  await close();
});

test("a session without models can still edit the prefilled multiline prompt or cancel it", async () => {
  const prompt = "First\nSecond";
  const { tui, save, screen, notify, close } = setup({ prompt }, []);
  await tui.waitForOpen();
  tui.press(enter);
  await tui.waitForOpen();
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("No models"), "error");
  tui.press(up);
  tui.press(enter);
  await tui.waitForOpen();
  expect(tui.isFocusable).toBe(true);
  tui.setFocused(true);
  expect(screen()).toMatch(/First[\s\S]*Second/);
  tui.type("x");
  tui.press(esc);
  await tui.waitForOpen();
  expect(screen()).toMatch(/→ Prompt\s+First Second/);
  expect(save).not.toHaveBeenCalled();
  tui.press(enter);
  await tui.waitForOpen();
  tui.type("!");
  tui.press(enter);
  await tui.waitForOpen();
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...DEFAULT_SETTINGS, prompt: `${prompt}!` });
  expect(screen()).toMatch(/→ Prompt\s+First Second!/);
  await close();
});

test("submitting an unchanged, empty or cancelled prompt never saves, and failed writes restore selection", async () => {
  const { tui, save, screen, notify, close } = setup({ prompt: "Old" }, []);
  await tui.waitForOpen();
  tui.press(up);
  for (const data of ["\r", "\x03", "\x15"]) {
    tui.press(enter);
    await tui.waitForOpen();
    tui.send(data);
    if (data === "\x15") tui.press(enter);
    await tui.waitForOpen();
    expect(screen()).toMatch(/→ Prompt\s+Old/);
    expect(save).not.toHaveBeenCalled();
  }
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("cannot be empty"), "error");
  save.mockRejectedValueOnce(new Error("private detail"));
  for (const expected of ["Old", "Old New"]) {
    tui.press(enter);
    await tui.waitForOpen();
    tui.send("\n");
    tui.type("New");
    tui.press(enter);
    await tui.waitForOpen();
    expect(screen()).toMatch(new RegExp(`→ Prompt\\s+${expected}\\s`));
  }
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, prompt: "Old\nNew" });
  await close();
});

test("a narrow prompt editor retains the IME cursor and external disposal closes settings", async () => {
  const { tui, zeroWidth, done, save } = setup({ prompt: "First\nNext 🐈" });
  await tui.waitForOpen();
  tui.press(up);
  tui.press(enter);
  await tui.waitForOpen();
  expect(zeroWidth().every((line) => visibleWidth(line) === 0)).toBe(true);
  tui.setFocused(true);
  for (const width of [1, 2, 3, 30]) {
    tui.invalidate();
    const frame = tui.resize({ rows: 4, width });
    expect(frame).toHaveLength(1);
    expect(visibleWidth(frame[0])).toBeLessThanOrEqual(width);
    if (width >= 3) expect(frame[0]).toContain(CURSOR_MARKER);
  }
  tui.dispose();
  await done;
  expect(tui.openCount).toBe(2);
  expect(save).not.toHaveBeenCalled();
});

test("a failed write restores the previous value and permits retry even if notification fails", async () => {
  const { tui, screen, save, notify, close } = setup();
  const pending = Promise.withResolvers<void>();
  save.mockReturnValueOnce(pending.promise);
  notify.mockImplementationOnce(() => {
    throw new Error("UI unavailable");
  });
  await tui.waitForOpen();
  tui.press(down);
  tui.press(down);
  tui.press(enter);
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(tui.isOpen).toBe(false);
  pending.reject(new Error("private detail"));
  await tui.waitForOpen();
  expect(notify).toHaveBeenCalledWith(expect.not.stringContaining("private detail"), "error");
  expect(screen()).toMatch(/→ Thinking level\s+off/);
  tui.press(enter);
  await tui.waitForOpen();
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
  expect(screen()).toMatch(/→ Thinking level\s+low/);
  await close();
});

test.each([down, up] as const)(
  "aborting an open picker or editor closes without reopening the list (%s)",
  async (key) => {
    const { tui, controller, save, done } = setup();
    await tui.waitForOpen();
    tui.press(key);
    tui.press(enter);
    await tui.waitForOpen();
    controller.abort();
    await done;
    expect(tui.isOpen).toBe(false);
    expect(tui.openCount).toBe(2);
    expect(save).not.toHaveBeenCalled();
  },
);

test("a write that fails after shutdown cannot report to the next session or reopen settings", async () => {
  const { tui, controller, save, notify, done } = setup();
  const pending = Promise.withResolvers<void>();
  save.mockReturnValueOnce(pending.promise);
  await tui.waitForOpen();
  tui.press(enter);
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  controller.abort();
  pending.reject(new Error("write failed"));
  await done;
  expect(tui.openCount).toBe(1);
  expect(notify).not.toHaveBeenCalled();
});

test("a late confirmation cannot save or reopen the retired UI", async () => {
  const { tui, controller, confirm, save, done, ctx } = setup();
  const pending = Promise.withResolvers<boolean>();
  confirm.mockReturnValueOnce(pending.promise);
  await tui.waitForOpen();
  tui.press(enter);
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  controller.abort();
  Object.defineProperty(ctx, "ui", {
    get: () => {
      throw new Error("retired UI");
    },
  });
  pending.resolve(true);
  await done;
  expect(tui.openCount).toBe(1);
  expect(save).not.toHaveBeenCalled();
});
