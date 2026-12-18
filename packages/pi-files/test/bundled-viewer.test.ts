import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { stripTerminalSequences, type TuiAltScreen } from "@earendil-works/pi-tui";
import { FullscreenTerminal } from "@narumitw/pi-tui-kit/testing";
import { afterAll, expect, it, vi } from "vitest";
import { agentDir, cleanupSmokeRoot, createFixture, packageDir } from "./smoke-fixture.js";

afterAll(cleanupSmokeRoot);

it.each([24, 48])("lets the bundled editor submit with the viewer open after /reload at %i rows", checkEditor);

async function checkEditor(rows: number) {
  const pi: typeof import("@earendil-works/pi-coding-agent") = await import(
    new URL("./bundle/index.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href
  );
  const { cwd } = createFixture();
  const terminal = new FullscreenTerminal();
  terminal.rows = rows;
  const runtime = await pi.createAgentSessionRuntime(
    async ({ sessionManager }) => {
      const services = await pi.createAgentSessionServices({
        cwd,
        agentDir,
        settingsManager: pi.SettingsManager.inMemory({ quietStartup: true, cacheWarming: "off" }),
        resourceLoaderOptions: {
          noExtensions: true,
          noSkills: true,
          noPromptTemplates: true,
          noContextFiles: true,
          noThemes: true,
          additionalExtensionPaths: [join(packageDir, "dist", "index.ts")],
        },
      });
      const result = await pi.createAgentSessionFromServices({ services, sessionManager, noTools: "all" });
      return { ...result, services, diagnostics: services.diagnostics };
    },
    { cwd, agentDir, sessionManager: pi.SessionManager.inMemory(cwd) },
  );
  const app = new pi.InteractiveMode(runtime, { tuiMode: "fullscreen", terminal, initialThemeSetting: "dark" });
  try {
    await app.init();
    const renderer = Reflect.get(app, "renderer") as TuiAltScreen;
    const screen = () => {
      renderer.renderNow();
      return renderer.getScreenLines().map(stripTerminalSequences);
    };
    const click = (col: number, row: number) => {
      terminal.input(`\x1b[<0;${col + 1};${row + 1}M`);
      terminal.input(`\x1b[<0;${col + 1};${row + 1}m`);
    };
    const first = runtime.session.prompt("/files open allowed.txt");
    await vi.waitFor(() => expect(screen().join("\n")).toContain("allowed original"));
    terminal.input("\x1b");
    await first;
    terminal.input("/reload");
    terminal.input("\r");
    await vi.waitFor(() => expect(screen().join("\n")).toContain("Reloaded keybindings"));
    terminal.input("draft");
    const row = screen().findIndex((line) => line.includes("draft"));
    expect(row).toBeGreaterThan(0);
    const released = vi.fn();
    const command = runtime.session.prompt("/files open outside.txt").then(released);
    await vi.waitFor(() => expect(renderer.hasOverlay()).toBe(true));
    const fileRow = screen().findIndex((line) => line.includes("outside original"));
    expect(fileRow).toBeGreaterThan(0);
    expect(screen()[row]).toContain("draft");
    click(16, row);
    terminal.input(" text");
    expect(screen()[row]).toContain("draft text");
    await nextTurn();
    expect(released).toHaveBeenCalledOnce();
    const input = app.getUserInput();
    terminal.input("\r");
    await expect(input).resolves.toBe("draft text");
    expect(renderer.hasOverlay()).toBe(true);
    click(8, fileRow);
    const copy = vi.spyOn(renderer, "copyActiveSelectionToClipboard").mockResolvedValue(true);
    for (const data of ["\x1b[20", "0~", "\x18", "\x1b", "\x03", "\x1b[20", "1~"]) terminal.input(data);
    expect(copy).not.toHaveBeenCalled();
    expect(renderer.hasOverlay()).toBe(true);
    terminal.input("\x18");
    expect(copy).toHaveBeenCalledOnce();
    terminal.input("\x1b");
    await command;
    expect(renderer.hasOverlay()).toBe(false);
  } finally {
    app.stop("resume-hint");
    await runtime.dispose();
  }
}
