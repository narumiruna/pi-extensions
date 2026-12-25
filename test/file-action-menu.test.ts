import { mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fauxProvider } from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
  Container,
  getKeybindings,
  getOsc8LinkAtColumn,
  setCapabilityOverrides,
  setKeybindings,
  stripTerminalSequences,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { afterAll, expect, test, vi } from "vitest";
import { agentDir, cleanupSmokeRoot, disposeNativeSession, sdk } from "../packages/pi-files/test/smoke-fixture.js";
import { createScopeUIHost, nativeKeys } from "../packages/pi-files/test/ui-host.js";
import { stubRawInput } from "../packages/pi-inline/test/inline-session-fixture.js";
import { interactiveMarkdownTheme } from "./interactive-markdown.js";

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@earendil-works/pi-coding-agent")>()),
  copyToClipboard: vi.fn(async (_text: string) => {}),
}));

sdk.initTheme("dark", false);
const { theme } = await import(
  new URL("./modes/interactive/theme/theme.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href
);
const originalKeys = getKeybindings();
setCapabilityOverrides({ hyperlinks: true });
afterAll(() => {
  setCapabilityOverrides({});
  setKeybindings(originalKeys);
  cleanupSmokeRoot();
});

async function loadSession(cwd: string, order: string[]) {
  // Import built factories through Vitest so the clipboard mock also applies to generated code.
  const extensionFactories: ExtensionFactory[] = [];
  for (const name of order) {
    const entry = resolve(`packages/pi-${name}/dist/index.ts`);
    extensionFactories.push((await import(entry)).default);
  }
  const eventBus = sdk.createEventBus();
  const requests = vi.fn();
  eventBus.on("files:viewer-offer:v1", requests);
  const settingsManager = sdk.SettingsManager.inMemory({ cacheWarming: "off" });
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir,
    eventBus,
    extensionFactories,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  expect(resourceLoader.getExtensions().errors).toEqual([]);
  const { session } = await sdk.createAgentSession({
    cwd,
    agentDir,
    resourceLoader,
    sessionManager: sdk.SessionManager.inMemory(cwd),
    settingsManager,
    noTools: "all",
    model: fauxProvider().getModel(),
  });
  return { session, requests };
}

const href = "./Release%20Notes.md#L2";
for (const order of [["inline", "files"], ["files", "inline"], ["inline"], ["files"]]) {
  test(`file links with ${order.join(" then ")}`, async ({ onTestFinished }) => {
    onTestFinished(stubRawInput());
    const cwd = mkdtempSync(join(agentDir, "workspace-"));
    const file = join(cwd, "Release Notes.md");
    writeFileSync(file, "First line\nSecond line\n");
    const { session, requests } = await loadSession(cwd, order);
    const inline = order.includes("inline");
    const files = order.includes("files");
    const keys = nativeKeys();
    setKeybindings(keys);
    const openUrl = vi.fn();
    const document = new Container();
    const host = createScopeUIHost("fullscreen", keys, theme, {
      document,
      openUrl,
      copySelection: vi.fn(async () => true),
    });
    onTestFinished(async () => {
      await disposeNativeSession(session);
      host.dispose();
    });
    await session.bindExtensions({ mode: "tui", uiContext: host.ui });
    const copy = vi.mocked(sdk.copyToClipboard).mockClear();
    const markdownTheme = await interactiveMarkdownTheme(cwd);
    const draw = () => {
      document.clear();
      const transformers = session.extensionRunner.getMarkdownTransformers();
      document.addChild(new sdk.UserMessageComponent(`[Notes](${href})`, markdownTheme, 0, transformers));
    };
    const frame = () => host.screen().map(stripTerminalSequences).join("\n");
    function point(text: string) {
      const lines = host.screen();
      const row = lines.findIndex((line) => stripTerminalSequences(line).includes(text));
      expect(row).toBeGreaterThanOrEqual(0);
      const line = stripTerminalSequences(lines[row]);
      return { row, col: visibleWidth(line.slice(0, line.indexOf(text))), line: lines[row] };
    }
    async function click(text: string) {
      const { col, row } = point(text);
      for (const suffix of ["M", "m"]) {
        const report = `\x1b[<0;${col + 1};${row + 1}${suffix}`;
        // Pi handles mouse reports before Inline's raw stdin observer.
        host.send(report);
        process.stdin.emit("data", report);
      }
      await Promise.resolve();
    }
    async function hover() {
      const { col, row } = point("Notes");
      process.stdin.emit("data", `\x1b[<35;${col + 1};${row + 1}M`);
      await vi.waitFor(() => expect(frame()).toContain("Second line"));
      expect(frame()).not.toContain("First line");
    }
    async function menu() {
      await click("📄");
      expect(requests).toHaveBeenCalledExactlyOnceWith({
        session: session.sessionManager,
        href,
        offer: expect.any(Function),
      });
      expect(frame()).toContain("Copy path");
      expect(frame()).toContain("Open in window");
      expect(frame()).not.toContain("Second line");
      expect(host.calls).toHaveLength(0);
    }

    draw();
    if (inline && files) {
      await hover();
      await menu();
      await click("Notes");
      expect(host.tui.hasOverlay()).toBe(false);
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(pathToFileURL(file).href);
      openUrl.mockClear();
      requests.mockClear();
      await menu();
      expect(copy).not.toHaveBeenCalled();
      await click("Copy path");
      expect(host.tui.hasOverlay()).toBe(false);
      expect(copy).toHaveBeenCalledExactlyOnceWith(href);
      await hover();
      await session.reload();
      draw();
      requests.mockClear();
    }
    const label = point("Notes");
    // Pi looks up the literal %20 path. Only Inline decodes it to the existing file.
    const target = inline ? pathToFileURL(file).href : undefined;
    expect(getOsc8LinkAtColumn(label.line, label.col)).toBe(target);
    await click("Notes");
    if (inline) expect(openUrl).toHaveBeenCalledExactlyOnceWith(target);
    else expect(openUrl).not.toHaveBeenCalled();
    expect(requests).not.toHaveBeenCalled();
    expect(host.calls).toHaveLength(0);

    if (!inline) {
      expect(frame()).not.toContain("📄");
      await session.prompt("/files open Release Notes.md");
    } else if (!files) {
      await click("📄");
      expect(host.tui.hasOverlay()).toBe(false);
      expect(copy).toHaveBeenCalledExactlyOnceWith(href);
    } else {
      await menu();
      await click("Open in window");
    }
    if (files) {
      await vi.waitFor(() => expect(frame()).toContain("First line"));
      expect(frame()).toContain("Second line");
      expect(host.calls).toHaveLength(1);
      host.send("\x1b");
      expect(host.tui.hasOverlay()).toBe(false);
      expect(host.tui.getFocusedComponent()).toBe(host.prompt);
    }
    expect(copy).toHaveBeenCalledTimes(inline ? 1 : 0);
    expect(openUrl).toHaveBeenCalledTimes(inline ? 1 : 0);
    expect(host.prompt.getText()).toBe("native prompt");
  });
}
