import { on } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { InMemoryCredentialStore, InMemoryModelsStore } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  getAgentDir,
  InteractiveMode,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
  type ProgramStatus,
  replaceControlCharacters,
  stripTerminalSequences,
  TuiAltScreen,
  TuiMainScreen,
} from "@earendil-works/pi-tui";
import { FullscreenTerminal } from "@narumitw/pi-tui-kit/testing";
import type { Command } from "./index.js";
import { createInspector, extensionPath, inspectorFirst } from "./inspect.ts";
import { createMock } from "./mock.ts";
import { diffScreens, screenStyles, waitForScreen } from "./observe.ts";
import type { Reply, Snapshot } from "./output.js";

class DebugTerminal extends FullscreenTerminal {
  status = "idle";
  cursor: { col: number; row?: number } | null = null;
  renderer?: TuiAltScreen | TuiMainScreen;

  trackHandoffs() {
    const terminal = this;
    for (const { prototype } of [TuiAltScreen, TuiMainScreen]) {
      const start = prototype.start;
      prototype.start = function () {
        if (this.terminal === terminal) terminal.renderer = this;
        start.call(this);
      };
    }
  }

  override setProgramStatus(status?: ProgramStatus) {
    if (status) this.status = status.kind ? `${status.state}:${status.kind}` : status.state;
  }

  override hideCursor() {
    this.cursor = null;
  }

  override write(data: string) {
    const show = data.lastIndexOf("\x1b[?25h");
    if (show >= 0) {
      const position = data.slice(0, show).match(/\[(\d+);(\d+)H$/);
      if (position) this.cursor = { col: Number(position[2]), row: Number(position[1]) };
    } else if (data.includes("\x1b[?25l")) {
      this.hideCursor();
    } else if (data.endsWith("G")) {
      const column = data.match(/\[(\d+)G$/);
      this.cursor = column ? { col: Number(column[1]) } : null;
    }
  }

  capture(pending: number) {
    const renderer = this.renderer;
    if (!renderer) throw new Error("Pi has not started a terminal renderer.");
    renderer.renderNow();
    let lines: string[];
    let row = this.cursor?.row;
    if (renderer.mode === "fullscreen") {
      lines = renderer.getScreenLines();
    } else {
      const { previousLines, previousViewportTop, hardwareCursorRow } = renderer.captureRenderState();
      lines = previousLines.slice(previousViewportTop, previousViewportTop + this.rows);
      row = hardwareCursorRow - previousViewportTop + 1;
    }
    const cursor =
      this.cursor && row !== undefined && row > 0 && row <= this.rows ? { col: this.cursor.col, row } : null;
    const position = cursor ? `${cursor.col},${cursor.row}` : "hidden";
    const screen: Snapshot = {
      kind: "screen",
      cols: this.columns,
      rows: this.rows,
      status: this.status,
      cursor,
      tuiMode: renderer.mode,
      pendingReplies: pending,
      header: `Pi ${this.columns}x${this.rows} | ${this.status} | cursor ${position} | ${renderer.mode} | pending replies: ${pending}`,
      text: lines.map((line) => replaceControlCharacters(stripTerminalSequences(line)).trimEnd()).join("\n"),
    };
    return { screen, lines };
  }
}

async function start({ extensions = [], tuiMode = "fullscreen", cols = 80, rows = 24 }: Command) {
  const inspector = createInspector(extensions);
  const { log } = inspector;
  log(`extensions: ${extensions.join(", ") || "none"}`);
  const mock = createMock(log);
  let current: AgentSession | undefined;
  let baseline: Snapshot | undefined;

  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsStore: new InMemoryModelsStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  const runtime = await createAgentSessionRuntime(
    async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
      const services = await createAgentSessionServices({
        cwd,
        agentDir,
        modelRuntime,
        settingsManager: SettingsManager.inMemory({
          tuiMode,
          showHardwareCursor: true,
          cacheWarming: "off",
          retry: { enabled: false },
        }),
        resourceLoaderOptions: {
          noExtensions: true,
          noSkills: true,
          noPromptTemplates: true,
          noContextFiles: true,
          noThemes: true,
          additionalExtensionPaths: extensions.map(extensionPath),
          extensionsOverride: inspectorFirst,
          extensionFactories: [
            {
              name: "pi-debug",
              factory: (api) => {
                mock.install(api);
                api.on("session_start", (event) => {
                  if (current) inspector.watch(current.extensionRunner);
                  log(`session_start ${event.reason}`);
                });
                api.on("tool_execution_start", () => log("tool_execution_start"));
                api.on("tool_execution_end", (event) =>
                  log(event.isError ? "tool_execution_end error" : "tool_execution_end"),
                );
                api.on("message_end", ({ message }) => {
                  if (message.role === "assistant") log(`assistant ${message.stopReason}`);
                });
                api.on("session_shutdown", (event) => log(`session_shutdown ${event.reason}`));
                api.on("ui_prompt_start", (event) => log(`ui_prompt_start ${event.kind}`));
                api.on("ui_prompt_end", () => log("ui_prompt_end"));
                api.on("agent_start", () => log("agent_start"));
                api.on("agent_settled", (event) => log(event.aborted ? "agent_settled aborted" : "agent_settled"));
              },
            },
          ],
        },
      });
      const [failure] = services.resourceLoader.getExtensions().errors;
      if (failure)
        throw new Error(
          `Failed to load workspace extension: ${extensions.find((name) => extensionPath(name) === failure.path) ?? "unknown"}.`,
        );
      const result = await createAgentSessionFromServices({
        services,
        sessionManager,
        sessionStartEvent,
        model: mock.faux.getModel(),
      });
      current = result.session;
      inspector.watch(current.extensionRunner);
      return { ...result, services, diagnostics: services.diagnostics };
    },
    { cwd: process.cwd(), agentDir: getAgentDir(), sessionManager: SessionManager.create(process.cwd()) },
  );

  const terminal = new DebugTerminal();
  terminal.trackHandoffs();
  terminal.columns = cols;
  terminal.rows = rows;
  const app = new InteractiveMode(runtime, { terminal, tuiMode, initialThemeSetting: "dark" });
  await app.init();
  void app.run();

  return {
    async handle(command: Command): Promise<Reply> {
      switch (command.action) {
        case "send":
          for (const char of command.text ?? "") terminal.input(char);
          for (const key of command.keys ?? []) terminal.input(key);
          break;
        case "resize":
          terminal.columns = command.cols ?? terminal.columns;
          terminal.rows = command.rows ?? terminal.rows;
          terminal.onResize?.();
          break;
        case "reply": {
          const error = mock.reply(command);
          if (error) return { kind: "error", text: error };
          break;
        }
        case "log":
          return { kind: "log", events: inspector.events };
      }
      if (["start", "send", "resize", "reply"].includes(command.action)) await delay(60);
      const frame = await waitForScreen(() => {
        const captured = terminal.capture(mock.pending);
        // A start timeout leaves the terminal open. Keep its first frame as the fallback.
        if (command.action === "start") baseline ??= captured.screen;
        return captured;
      }, command.waitFor);
      if ("kind" in frame) return frame;
      const { screen, lines } = frame;
      switch (command.action) {
        case "start":
        case "baseline":
          baseline = screen;
          return screen;
        case "diff":
          return baseline ? diffScreens(baseline, screen) : { kind: "error", text: "Use baseline before diff." };
        case "styles":
          return screenStyles(lines, screen.cols);
        case "inspect":
          return inspector.read(runtime.session.extensionRunner, screen);
        default:
          return screen;
      }
    },
    async close() {
      inspector.close();
      app.stop();
      await runtime.dispose();
    },
  };
}

if (!process.send) throw new Error("Use pi_debug start to launch the driver.");
let debug: Awaited<ReturnType<typeof start>> | undefined;
for await (const [command] of on(process, "message", { close: ["disconnect"] })) {
  debug ??= await start(command);
  const reply = await debug.handle(command);
  if (process.connected) process.send(reply);
}
await debug?.close();
process.exit(0);
