import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fauxAssistantMessage, fauxProvider, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { type Component, stripTerminalSequences, type TuiAltScreen } from "@earendil-works/pi-tui";
import { FullscreenTerminal } from "@narumitw/pi-tui-kit/testing";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

const root = await mkdtemp(join(tmpdir(), "pi-floating-focus-"));
const agentDir = join(root, "agent");

beforeAll(async () => {
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");
  await mkdir(agentDir);
  await writeFile(join(root, "note.txt"), "project text");
  await writeFile(
    join(agentDir, "pi-btw.json"),
    JSON.stringify({ layout: "floating", keybindings: { switchPane: "f6" } }),
  );
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

for (const first of ["btw", "files"] as const) {
  test.for(["f6", "f7"] as const)(`bundled Pi opens ${first} first with BTW on F6 and Files on %s`, async (key) => {
    const pi: typeof import("@earendil-works/pi-coding-agent") = await import(
      new URL("./bundle/index.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href
    );
    await writeFile(join(agentDir, "pi-file-context.json"), JSON.stringify({ focusShortcut: key }));
    const provider = fauxProvider({ tokensPerSecond: Infinity });
    provider.setResponses([fauxAssistantMessage("side answer")]);
    const modelRuntime = await pi.ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      modelsStorePath: join(agentDir, "models-store.json"),
      refreshOnCreate: false,
    });
    modelRuntime.registerNativeProvider(provider.provider);
    const runtime = await pi.createAgentSessionRuntime(
      async ({ sessionManager }) => {
        const services = await pi.createAgentSessionServices({
          cwd: root,
          agentDir,
          modelRuntime,
          settingsManager: pi.SettingsManager.inMemory({ quietStartup: true, cacheWarming: "off" }),
          resourceLoaderOptions: {
            noExtensions: true,
            noSkills: true,
            noPromptTemplates: true,
            noContextFiles: true,
            noThemes: true,
            additionalExtensionPaths: ["pi-btw", "pi-files"].map((name) => resolve("packages", name, "dist/index.ts")),
          },
        });
        const result = await pi.createAgentSessionFromServices({
          services,
          sessionManager,
          model: provider.getModel(),
          noTools: "all",
        });
        return { ...result, services, diagnostics: services.diagnostics };
      },
      { cwd: root, agentDir, sessionManager: pi.SessionManager.inMemory(root) },
    );
    const terminal = new FullscreenTerminal();
    terminal.rows = 48;
    const app = new pi.InteractiveMode(runtime, { tuiMode: "fullscreen", terminal, initialThemeSetting: "dark" });
    try {
      await app.init();
      const renderer = Reflect.get(app, "renderer") as TuiAltScreen;
      const focused = () => renderer.getFocusedComponent();
      const editor = focused();
      const keys = { btw: "\x1b[17~", files: key === "f6" ? "\x1b[17~" : "\x1b[18~" };
      const windows = new Map<string, Component | null>();
      const changes = vi.spyOn(renderer, "setFocus");
      function press(data: string) {
        changes.mockClear();
        terminal.input(data);
        expect(changes).toHaveBeenCalledTimes(1);
      }
      for (const name of [first, first === "btw" ? "files" : "btw"] as const) {
        await runtime.session.prompt(name === "btw" ? "/btw side question" : "/files open note.txt");
        await vi.waitFor(() => {
          renderer.renderNow();
          const frame = renderer.getScreenLines().map(stripTerminalSequences).join("\n");
          expect(frame).toContain(name === "btw" ? "side answer" : "project text");
        });
        expect(focused() === editor).toBe(false);
        windows.set(name, focused());
        press(keys[name]);
        expect(focused() === editor).toBe(true);
      }
      if (key === "f7") {
        press(keys.files);
        expect(focused() === windows.get("files")).toBe(true);
        press(keys.files);
        expect(focused() === editor).toBe(true);
      }
      press(keys.btw);
      const selected = focused();
      const winner = selected === windows.get("btw") ? "btw" : "files";
      expect(selected === windows.get(winner)).toBe(true);
      if (key !== "f6") expect(winner).toBe("btw");
      const remaining = winner === "btw" ? "files" : "btw";
      terminal.input("\x03");
      await vi.waitFor(() => expect(focused() === editor).toBe(true));
      press(keys[remaining]);
      expect(focused() === windows.get(remaining)).toBe(true);
      terminal.input("\x03");
      await vi.waitFor(() => expect(renderer.hasOverlay()).toBe(false));
      expect(focused() === editor).toBe(true);
    } finally {
      vi.restoreAllMocks();
      app.stop("resume-hint");
      await runtime.dispose();
    }
  });
}
