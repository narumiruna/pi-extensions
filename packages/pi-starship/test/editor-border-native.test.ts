import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  CustomEditor,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  type ExtensionContext,
  type ExtensionFactory,
  InteractiveMode,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
  CURSOR_MARKER,
  foregroundAnsi,
  getCapabilities,
  getKeybindings,
  setKeybindings,
  stripTerminalSequences,
} from "@earendil-works/pi-tui";
import { FullscreenTerminal } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import { validateConfigDocument } from "../src/config.js";
import { createEditorBorders } from "../src/editor-borders.js";

type Indicator = Parameters<CustomEditor["setWorkingStatusIndicator"]>[0];

class ProbeEditor extends CustomEditor {
  status: Indicator;

  override setWorkingStatusIndicator(indicator: Indicator) {
    super.setWorkingStatusIndicator(indicator);
    this.status = indicator;
  }

  override renderTopBorder(width: number, hiddenLineCount: number) {
    return super.renderTopBorder(width, hiddenLineCount);
  }

  override renderBottomBorder(width: number, hiddenLineCount: number) {
    return super.renderBottomBorder(width, hiddenLineCount);
  }
}

for (const mode of ["regular", "fullscreen"] as const) {
  test(`native and custom editor borders preserve Pi behavior in ${mode} mode`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "starship-editor-native-"));
    const keys = getKeybindings();
    vi.stubEnv("PI_CODING_AGENT_DIR", directory);
    vi.stubEnv("PI_OFFLINE", "1");
    const terminal = new FullscreenTerminal();
    const gate = Promise.withResolvers<void>();
    const borders = createEditorBorders();
    let editor: ProbeEditor | undefined;
    let context: ExtensionContext | undefined;
    const probe: ExtensionFactory = (pi) => {
      pi.registerCommand("fixture-complete", { description: "Test native autocomplete", handler: async () => {} });
      pi.on("session_start", (_event, ctx) => {
        context = ctx;
        ctx.ui.setWorkingIndicator({ frames: ["A", "B"], intervalMs: 20 });
      });
    };
    const faux = fauxProvider({ tokensPerSecond: Infinity });
    faux.setResponses([
      async () => {
        await gate.promise;
        return fauxAssistantMessage("done");
      },
    ]);
    let host: Awaited<ReturnType<typeof createAgentSessionRuntime>> | undefined;
    let app: InteractiveMode | undefined;
    let prompt: Promise<void> | undefined;
    try {
      const modelRuntime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
        modelsStorePath: join(directory, "models-store.json"),
      });
      modelRuntime.registerNativeProvider(faux.provider);
      const history = SessionManager.inMemory(directory);
      history.appendMessage({
        role: "user",
        content: [
          { type: "text", text: "earlier" },
          { type: "text", text: "" },
          { type: "text", text: " prompt" },
        ],
        timestamp: 1,
      });
      host = await createAgentSessionRuntime(
        async ({ cwd, agentDir, sessionManager }) => {
          const services = await createAgentSessionServices({
            cwd,
            agentDir,
            modelRuntime,
            settingsManager: SettingsManager.inMemory({
              quietStartup: true,
              compaction: { enabled: false },
              retry: { enabled: true, maxRetries: 1, baseDelayMs: 1000 },
            }),
            resourceLoaderOptions: {
              noExtensions: true,
              noSkills: true,
              noPromptTemplates: true,
              noContextFiles: true,
              noThemes: true,
              extensionFactories: [probe],
            },
          });
          return {
            ...(await createAgentSessionFromServices({
              services,
              sessionManager,
              model: faux.getModel(),
              noTools: "all",
            })),
            services,
            diagnostics: services.diagnostics,
          };
        },
        { cwd: directory, agentDir: directory, sessionManager: history },
      );
      app = new InteractiveMode(host, { tuiMode: mode, terminal, initialThemeSetting: "dark" });
      await app.init();
      assert.ok(context);
      const { ui } = context;
      terminal.input("\x1b[A");
      assert.equal(ui.getEditorText(), "earlier prompt");
      ui.setEditorText("");
      ui.setEditorComponent((tui, theme, keybindings) => {
        editor = new ProbeEditor(tui, theme, keybindings, { embedWorkingStatus: true });
        return editor;
      });
      assert.ok(editor);
      assert.equal(editor.status, undefined);
      assert.equal(editor.embedWorkingStatus, true);
      assert.match(editor.renderTopBorder(24, 2), /↑ 2 more/);
      assert.match(editor.renderBottomBorder(24, 2), /↓ 2 more/);
      terminal.input("draft");
      assert.equal(editor.getText(), "draft");
      assert.ok(editor.render(80).some((line) => line.includes(CURSOR_MARKER)));
      prompt = host.session.prompt("start the local fixture");
      await vi.waitFor(() => assert.equal(editor?.status?.kind, "working"), { interval: 5 });
      assert.ok(editor.status);
      const status: NonNullable<Indicator> = editor.status;
      const first = stripTerminalSequences(status.renderInBorder(80));
      assert.match(first, /^[AB] Working/u);
      await vi.waitFor(() => assert.notEqual(stripTerminalSequences(status.renderInBorder(80)), first), {
        interval: 5,
      });
      ui.setWorkingMessage("updated 中文");
      assert.match(stripTerminalSequences(status.renderInBorder(80)), /^[AB] updated 中文$/u);
      terminal.columns = 42;
      terminal.onResize?.();
      await vi.waitFor(() => assert.match(terminal.writes.join(""), /updated 中文/u), { interval: 5 });
      const config = validateConfigDocument(
        join(directory, "pi-starship.toml"),
        `
[editor.top_border]
symbol = '━'
style = 'pi:accent'
working_format = '$fill[ < $working > ](bold pi:accent)$fill'
[editor.bottom_border]
format = '$fill[ PI ](bg:236)$fill'
`,
      ).config;
      const writes = () => stripTerminalSequences(terminal.writes.join(""));
      ui.setWorkingIndicator({ frames: ["⠋"] });
      const narrowNative = stripTerminalSequences(editor.renderTopBorder(16, 0));
      ui.setEditorComponent(undefined);
      terminal.writes.length = 0;
      borders.sync(context, config);
      assert.equal(ui.getEditorText(), "draft");
      await vi.waitFor(
        () => {
          assert.ok(writes().includes("━━━━━━━━━━━ < ⠋ updated 中文 > ━━━━━━━━━━━"));
          assert.ok(writes().includes("─────────────────── PI ───────────────────"));
        },
        { interval: 5 },
      );
      terminal.writes.length = 0;
      terminal.columns = 16;
      terminal.onResize?.();
      await vi.waitFor(() => assert.ok(writes().includes(narrowNative), JSON.stringify(writes())), { interval: 5 });
      assert.doesNotMatch(writes(), /[━<>]/u);
      gate.resolve();
      await prompt;
      terminal.columns = 42;
      terminal.onResize?.();
      terminal.writes.length = 0;
      await vi.waitFor(() => assert.ok(writes().includes("━".repeat(42))), { interval: 5 });
      assert.doesNotMatch(writes(), /updated 中文/u);
      const colorMode = getCapabilities().trueColor ? "truecolor" : "256color";
      const darkAccent = foregroundAnsi(ui.theme.colors.accent, colorMode);
      assert.ok(terminal.writes.join("").includes(`${darkAccent}${"━".repeat(42)}`));
      terminal.writes.length = 0;
      assert.equal(ui.setTheme("light").success, true);
      const lightAccent = foregroundAnsi(ui.theme.colors.accent, colorMode);
      assert.notEqual(lightAccent, darkAccent);
      await vi.waitFor(() => assert.ok(terminal.writes.join("").includes(`${lightAccent}${"━".repeat(42)}`)), {
        interval: 5,
      });
      assert.equal(ui.getEditorText(), "draft");
      terminal.input("\x01");
      terminal.input("中");
      assert.equal(ui.getEditorText(), "中draft");
      ui.setEditorText("");
      terminal.input("\x1b[A");
      assert.equal(ui.getEditorText(), "start the local fixture");
      terminal.input("\x1b[A");
      assert.equal(ui.getEditorText(), "earlier prompt");
      ui.setEditorText("/fixture-c");
      terminal.input("\t");
      await vi.waitFor(() => assert.match(writes(), /fixture-complete/u), { interval: 5 });
      terminal.input("\t");
      await vi.waitFor(() => assert.match(ui.getEditorText(), /^\/fixture-complete\s*$/u), { interval: 5 });
      ui.setEditorText("retained draft");
      faux.setResponses([
        fauxAssistantMessage([], { stopReason: "error", errorMessage: "HTTP 429 rate limit" }),
        fauxAssistantMessage("recovered"),
      ]);
      terminal.writes.length = 0;
      const beforeRetry = faux.state.callCount;
      prompt = host.session.prompt("retry the local fixture");
      await vi.waitFor(() => assert.match(writes(), /── .*Retrying \(1\/1\)/u), { interval: 5 });
      assert.doesNotMatch(writes(), /< .*Retrying/u);
      terminal.input("\x1b");
      await prompt;
      assert.equal(faux.state.callCount, beforeRetry + 1, "Pi's native interrupt cancels retry before the second call");
      borders.dispose();
      assert.equal(ui.getEditorComponent(), undefined);
      assert.equal(ui.getEditorText(), "retained draft");
      terminal.input("!");
      assert.equal(ui.getEditorText(), "retained draft!");
      ui.setEditorText("");
      terminal.input("\x1b[A");
      assert.equal(ui.getEditorText(), "earlier prompt", "Pi restores the native editor's own history");
      ui.setEditorText("");
      borders.sync(context, config);
      terminal.input("\x1b[A");
      assert.equal(ui.getEditorText(), "retry the local fixture", "re-enabling loads saved prompts from the session");
    } finally {
      gate.resolve();
      try {
        await host?.session.abort();
        await prompt;
      } finally {
        borders.dispose();
        app?.stop("resume-hint");
        await host?.dispose();
        setKeybindings(keys);
        vi.unstubAllEnvs();
        rmSync(directory, { recursive: true, force: true });
      }
    }
  });
}
