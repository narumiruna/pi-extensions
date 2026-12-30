import { on } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import {
  type FauxResponseFactory,
  fauxAssistantMessage,
  fauxProvider,
  InMemoryCredentialStore,
  InMemoryModelsStore,
} from "@earendil-works/pi-ai";
import {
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
import type { Reply } from "./sandbox.js";

class DebugTerminal extends FullscreenTerminal {
  status = "idle";
  cursor = "hidden";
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
    this.cursor = "hidden";
  }

  override write(data: string) {
    const show = data.lastIndexOf("\x1b[?25h");
    if (show >= 0) {
      const position = data.slice(0, show).match(/\[(\d+);(\d+)H$/);
      if (position) this.cursor = `${position[2]},${position[1]}`;
    } else if (data.includes("\x1b[?25l")) {
      this.hideCursor();
    } else if (data.endsWith("G")) {
      this.cursor = data.match(/\[(\d+)G$/)?.[1] ?? "hidden";
    }
  }

  snapshot(pending: number) {
    const renderer = this.renderer;
    if (!renderer) throw new Error("Pi has not started a terminal renderer.");
    renderer.renderNow();
    let lines: string[];
    let cursor = this.cursor;
    if (renderer.mode === "fullscreen") {
      lines = renderer.getScreenLines();
    } else {
      const { previousLines, previousViewportTop, hardwareCursorRow } = renderer.captureRenderState();
      lines = previousLines.slice(previousViewportTop, previousViewportTop + this.rows);
      if (cursor !== "hidden") cursor += `,${hardwareCursorRow - previousViewportTop + 1}`;
    }
    const header = `Pi ${this.columns}x${this.rows} | ${this.status} | cursor ${cursor} | ${renderer.mode} | pending replies: ${pending}`;
    return [header, ...lines.map((line) => replaceControlCharacters(stripTerminalSequences(line)).trimEnd())].join(
      "\n",
    );
  }
}

async function start({ extensions = [], tuiMode = "fullscreen", cols = 80, rows = 24 }: Command) {
  const events: string[] = [];
  function log(event: string) {
    events.push(event);
    if (events.length > 20) events.shift();
  }

  log(`extensions: ${extensions.join(", ") || "none"}`);
  const pending = new Set<(text: string) => void>();
  const faux = fauxProvider();
  const waitForReply: FauxResponseFactory = async (_, options) => {
    faux.appendResponses([waitForReply]);
    const { promise, resolve } = Promise.withResolvers<string>();
    const abort = () => resolve("");
    const signal = options?.signal;
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
    pending.add(resolve);
    log("model.request");
    const text = await promise;
    pending.delete(resolve);
    signal?.removeEventListener("abort", abort);
    log(signal?.aborted ? "model.abort" : "model.reply");
    return fauxAssistantMessage(text);
  };
  faux.setResponses([waitForReply]);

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
          additionalExtensionPaths: extensions.map((name) => `/repo/packages/${name}/src/index.ts`),
          extensionFactories: [
            (api) => {
              api.registerProvider(faux.provider);
              api.on("session_start", (event) => log(`session_start ${event.reason}`));
              api.on("session_shutdown", (event) => log(`session_shutdown ${event.reason}`));
              api.on("ui_prompt_start", (event) => log(`ui_prompt_start ${event.kind}`));
              api.on("ui_prompt_end", () => log("ui_prompt_end"));
              api.on("agent_start", () => log("agent_start"));
              api.on("agent_settled", (event) => log(event.aborted ? "agent_settled aborted" : "agent_settled"));
            },
          ],
        },
      });
      const [failure] = services.resourceLoader.getExtensions().errors;
      if (failure) throw new Error(`${failure.path}: ${failure.error}`);
      const result = await createAgentSessionFromServices({
        services,
        sessionManager,
        sessionStartEvent,
        model: faux.getModel(),
      });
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
          const answer = pending.values().next().value;
          if (!answer) return { text: "No mock request is waiting for a reply.", error: true };
          answer(command.text ?? "");
          break;
        }
        case "log":
          return { text: events.join("\n") || "No debug events yet." };
      }
      const deadline = performance.now() + 3000;
      if (command.action !== "screen") await delay(60);
      while (true) {
        const text = terminal.snapshot(pending.size);
        if (!process.connected || !command.waitFor || text.includes(command.waitFor)) return { text };
        if (performance.now() >= deadline) return { text: `Timed out waiting for screen text.\n${text}`, error: true };
        await delay(40);
      }
    },
    async close() {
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
