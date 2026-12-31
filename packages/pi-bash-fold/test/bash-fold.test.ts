import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { Container, stripTerminalSequences, type TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { FullscreenTerminal } from "@narumitw/pi-tui-kit/testing";
import { expect, test, vi } from "vitest";
import { createMockPi } from "../../../test/support.js";
import bashFold from "../src/index.js";

const pi: typeof import("@earendil-works/pi-coding-agent") = await import(
  new URL("./bundle/index.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href
);

const modes = ["regular", "fullscreen"] as const;

function startSession(mode: string, ui: unknown) {
  const mock = createMockPi();
  bashFold(mock.pi);
  const start = mock.events.get("session_start")?.[0];
  if (!start) throw new Error("Missing session_start handler");
  return start({ type: "session_start" }, { mode, ui });
}

test.each(["rpc", "print", "json"])("leaves the UI alone in %s mode", async (mode) => {
  const ui = { setWidget: vi.fn(), notify: vi.fn() };
  await startSession(mode, ui);
  expect(ui.setWidget).not.toHaveBeenCalled();
  expect(ui.notify).not.toHaveBeenCalled();
});

test("warns and leaves an unrecognized Pi layout untouched", async () => {
  const document = new Container();
  const pending = new Container();
  const addPending = pending.addChild;
  const tui = { children: [document, pending] };
  const ui = {
    setWidget: vi.fn((_key: string, factory?: (tui: unknown) => void) => factory?.(tui)),
    notify: vi.fn(),
  };
  await startSession("tui", ui);
  expect(ui.notify).toHaveBeenCalledWith(expect.stringContaining("default Bash display"), "warning");
  expect(ui.setWidget).toHaveBeenLastCalledWith("pi-bash-fold", undefined);
  expect(pending.addChild).toBe(addPending);
  expect(document.children).toEqual([]);
});

async function createApp(tuiMode: (typeof modes)[number], commandOutput = "short result\n") {
  const cwd = process.env.PI_CODING_AGENT_DIR;
  if (!cwd) throw new Error("Expected the Vitest temporary agent directory");
  vi.stubEnv("PI_OFFLINE", "1");
  const terminal = new FullscreenTerminal();
  const messageGate = Promise.withResolvers<void>();
  const commandGate = Promise.withResolvers<void>();
  const faux = fauxProvider({ tokensPerSecond: Infinity });
  faux.setResponses([fauxAssistantMessage("later message\n\n".repeat(35))]);
  const modelRuntime = await pi.ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(cwd, "models-store.json"),
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const history = pi.SessionManager.inMemory(cwd);
  history.appendMessage({
    role: "bashExecution",
    command: "old command",
    output: `${"earlier output\n".repeat(20)}21\n22\n23\n24\n25\n`,
    exitCode: 0,
    cancelled: false,
    truncated: false,
    timestamp: 1,
  });
  const runtime = await pi.createAgentSessionRuntime(
    async ({ sessionManager }) => {
      const services = await pi.createAgentSessionServices({
        cwd,
        agentDir: cwd,
        modelRuntime,
        settingsManager: pi.SettingsManager.inMemory({ quietStartup: true, cacheWarming: "off" }),
        resourceLoaderOptions: {
          noExtensions: true,
          noSkills: true,
          noPromptTemplates: true,
          noContextFiles: true,
          noThemes: true,
          additionalExtensionPaths: [join(import.meta.dirname, "..")],
          extensionFactories: [
            (api) => {
              api.on("message_update", () => messageGate.promise);
              api.on("user_bash", ({ command }) => {
                if (command !== "pwd") {
                  return { result: { output: "short result\n", exitCode: 1, cancelled: false, truncated: false } };
                }
                return {
                  operations: {
                    async exec(_command, _cwd, { onData }) {
                      onData(Buffer.from(commandOutput));
                      await commandGate.promise;
                      return { exitCode: 0 };
                    },
                  },
                };
              });
            },
          ],
        },
      });
      const session = await pi.createAgentSessionFromServices({
        services,
        sessionManager,
        model: faux.getModel(),
        noTools: "all",
      });
      return { ...session, services, diagnostics: services.diagnostics };
    },
    { cwd, agentDir: cwd, sessionManager: history },
  );
  const app = new pi.InteractiveMode(runtime, { tuiMode, terminal, initialThemeSetting: "dark" });
  const chat: Container = Reflect.get(app, "chatContainer");
  const pending: Container = Reflect.get(app, "pendingMessagesContainer");
  const transcript = () => stripTerminalSequences(chat.render(80).join("\n"));
  return { app, runtime, terminal, history, chat, pending, transcript, messageGate, commandGate };
}

test.each(modes)("folds native Bash rows in the %s transcript", async (tuiMode) => {
  const { app, runtime, terminal, history, chat, pending, transcript, messageGate, commandGate } =
    await createApp(tuiMode);
  let prompt: Promise<void> | undefined;
  try {
    await app.init();
    const border = "─".repeat(80);
    expect(transcript().replace(/ +$/gm, "")).toContain(
      `${border}\n ▸ $ old command  (ctrl+o to expand)\n 21\n 22\n 23\n 24\n 25\n${border}`,
    );
    expect(transcript()).not.toContain("earlier output");

    terminal.input("!wt switch");
    terminal.input("\r");
    await vi.waitFor(() => expect(transcript()).toContain("$ wt switch (exit 1)"));
    expect(transcript()).toContain("short result");
    expect(transcript()).toContain("ctrl+o to expand");
    const row = chat.children.at(-1);
    if (tuiMode === "fullscreen") {
      const renderer: TuiAltScreen = Reflect.get(app, "renderer");
      const click = (label: string) => {
        renderer.renderNow();
        const screen = renderer.getScreenLines().map(stripTerminalSequences);
        const y = screen.findIndex((line) => line.includes(label));
        expect(y, `Expected ${label} on screen`).toBeGreaterThanOrEqual(0);
        const x = visibleWidth(screen[y].slice(0, screen[y].indexOf(label)));
        terminal.input(`\x1b[<0;${x + 1};${y + 1}M`);
        terminal.input(`\x1b[<0;${x + 1};${y + 1}m`);
      };
      click("$ wt switch");
      expect(transcript()).toContain("▸ $ wt switch");
      click("▸ $ wt switch");
      expect(transcript()).toContain("short result");
      expect(transcript()).toContain("▾ $ wt switch  (ctrl+o to collapse)");
      expect(transcript()).not.toContain("earlier output");
      click("short result");
      click("▾ $ wt switch");
      expect(transcript()).toContain("short result");
      expect(transcript()).toContain("▸ $ wt switch");
    }
    expect(row?.render(0)).toEqual([]);
    for (const [width, previewLines] of [
      [1, 5],
      [12, 2],
      [80, 1],
    ]) {
      const lines = row?.render(width) ?? [];
      expect(lines).toHaveLength(3 + previewLines);
      expect(stripTerminalSequences(lines[0])).toBe("─".repeat(width));
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      expect(lines.at(-1)).toBe(lines[0]);
    }
    terminal.input("\x0f");
    expect(transcript()).toContain("earlier output");
    expect(transcript()).toContain("short result");
    expect(transcript()).toContain("$ wt switch  (ctrl+o to collapse)");
    expect(transcript().match(/ctrl\+o to collapse/g)).toHaveLength(2);
    expect(stripTerminalSequences(row?.render(14).join("\n") ?? "")).toContain("ctrl+o");
    terminal.input("\x0f");
    expect(transcript()).not.toContain("earlier output");
    expect(transcript()).toContain("short result");
    expect(transcript()).not.toContain("to collapse");

    prompt = runtime.session.prompt("start");
    await vi.waitFor(() => expect(Reflect.get(app, "streamingComponent")).toBeDefined());
    terminal.input("!!pwd");
    terminal.input("\r");
    await vi.waitFor(() => expect(transcript()).toContain("$ pwd (running)"));
    expect(transcript().match(/short result/g)).toHaveLength(2);
    expect(pending.render(80)).toEqual([]);
    terminal.input("\x0f");
    expect(transcript().match(/short result/g)).toHaveLength(2);
    expect(transcript()).toContain("$ pwd  (ctrl+o to collapse)");
    expect(pending.render(80)).toEqual([]);
    terminal.input("\x0f");
    commandGate.resolve();
    await vi.waitFor(() => expect(runtime.session.hasPendingBashMessages).toBe(true));
    expect(transcript()).not.toContain("(running)");
    expect(transcript().match(/short result/g)).toHaveLength(2);
    messageGate.resolve();
    await prompt;
    expect(transcript().match(/\$ pwd/g)).toHaveLength(1);
    expect(transcript().indexOf("$ pwd")).toBeLessThan(transcript().indexOf("later message"));
    if (tuiMode === "fullscreen") {
      const renderer: TuiAltScreen = Reflect.get(app, "renderer");
      renderer.renderNow();
      expect(renderer.getScreenLines().join("\n")).not.toContain("$ pwd");
    }
    expect(
      history.getBranch().filter((item) => item.type === "message" && item.message.role === "bashExecution"),
    ).toMatchObject([
      { message: { command: "old command" } },
      { message: { command: "wt switch", excludeFromContext: false } },
      { message: { command: "pwd", excludeFromContext: true, output: "short result\n" } },
    ]);
    terminal.input("/reload");
    terminal.input("\r");
    await vi.waitFor(() => expect(transcript()).toContain("Reloaded keybindings"));
    expect(transcript().match(/\$ pwd/g)).toHaveLength(1);
    expect(transcript().match(/short result/g)).toHaveLength(2);
    expect(transcript()).not.toContain("earlier output");
    terminal.input("\x0f");
    expect(transcript()).toContain("earlier output");
    expect(transcript().match(/short result/g)).toHaveLength(2);
  } finally {
    commandGate.resolve();
    messageGate.resolve();
    await prompt;
    app.stop("resume-hint");
    await runtime.dispose();
    vi.unstubAllEnvs();
  }
});

test.each(modes)("updates the last five visible lines as %s output streams and wraps", async (tuiMode) => {
  const { app, runtime, chat } = await createApp(tuiMode);
  try {
    await app.init();
    const running = new pi.BashExecutionComponent("preview", Reflect.get(app, "ui"), true);
    try {
      chat.addChild(running);
      const row = chat.children.at(-1);
      if (!row) throw new Error("Missing Bash row");
      const preview = (width: number) =>
        row
          .render(width)
          .slice(2, -1)
          .map((line) => stripTerminalSequences(line).trim());
      expect(preview(80)).toEqual([]);
      running.appendOutput("one\ntwo\nthree\nfour\nfive\n");
      expect(preview(80)).toEqual(["one", "two", "three", "four", "five"]);
      running.appendOutput("abcdef");
      expect(preview(80)).toEqual(["two", "three", "four", "five", "abcdef"]);
      running.appendOutput("ghijkl");
      expect(preview(80)).toEqual(["two", "three", "four", "five", "abcdefghijkl"]);
      expect(preview(8)).toEqual(["three", "four", "five", "abcdef", "ghijkl"]);
      expect(preview(80)).toEqual(["two", "three", "four", "five", "abcdefghijkl"]);

      const getOutput = vi.spyOn(running, "getOutput");
      row.render(80);
      expect.soft(getOutput).not.toHaveBeenCalled();
      running.appendOutput("\none\ntwo\nthree\nfour\nfive\n");
      running.appendOutput("\n");
      expect.soft(preview(80)).toEqual(["two", "three", "four", "five", ""]);
      running.appendOutput("\n".repeat(4));
      expect.soft(preview(80)).toEqual(["", "", "", "", ""]);
      running.appendOutput(`outside limit\n${"\n".repeat(pi.DEFAULT_MAX_LINES)}`);
      expect(preview(80)).toEqual(["", "", "", "", ""]);
    } finally {
      running.setComplete(0, false);
    }
  } finally {
    app.stop("resume-hint");
    await runtime.dispose();
    vi.unstubAllEnvs();
  }
});

test("preserves trailing blank lines when reloading truncated output", async () => {
  const output = `${"line\n".repeat(pi.DEFAULT_MAX_LINES - 1)}last text\n${"\n".repeat(5)}`;
  const { app, runtime, terminal, transcript, commandGate } = await createApp("regular", output);
  try {
    await app.init();
    terminal.input("!pwd");
    terminal.input("\r");
    commandGate.resolve();
    await vi.waitFor(() => expect(transcript()).toContain("▸ $ pwd (truncated)"));
    const preview = () =>
      transcript()
        .split("▸ $ pwd (truncated)")[1]
        ?.split("\n")
        .slice(1, 6)
        .map((line) => line.trim());
    expect(preview()).toEqual(["", "", "", "", ""]);
    await Reflect.get(app, "handleReloadCommand").call(app);
    expect(preview()).toEqual(["", "", "", "", ""]);
  } finally {
    commandGate.resolve();
    app.stop("resume-hint");
    await runtime.dispose();
    vi.unstubAllEnvs();
  }
});

test("ignores a preview arrow when the running status fills the command summary", async () => {
  const { app, runtime, chat } = await createApp("fullscreen");
  try {
    await app.init();
    const running = new pi.BashExecutionComponent("preview", Reflect.get(app, "ui"));
    try {
      chat.addChild(running);
      running.appendOutput("▸ data\n");
      const row = chat.children.at(-1);
      if (!row?.handleMouse) throw new Error("Missing Bash mouse handler");
      const lines = row.render(10).map(stripTerminalSequences);
      expect(lines[1]).not.toContain("▸");
      expect(lines[2]).toContain(" ▸ data");
      const result = row.handleMouse({
        type: "click",
        button: "left",
        x: 1,
        y: 2,
        screenX: 1,
        screenY: 2,
        width: 10,
        height: lines.length,
        shift: false,
        alt: false,
        ctrl: false,
      });
      expect(result).toBeUndefined();
      expect(stripTerminalSequences(row.render(80)[1])).toContain("▸ $ preview");
    } finally {
      running.setComplete(0, false);
    }
  } finally {
    app.stop("resume-hint");
    await runtime.dispose();
    vi.unstubAllEnvs();
  }
});

test.each(modes)("keeps pending Bash rows through both %s compaction rebuilds", async (tuiMode) => {
  const { app, runtime, terminal, history, chat, pending, transcript } = await createApp(tuiMode);
  try {
    await app.init();
    const ui = Reflect.get(app, "ui");
    const earlier = new pi.BashExecutionComponent("earlier", ui);
    earlier.setComplete(1, false);
    pending.addChild(earlier);
    // Reload migrates a component that is already in Pi's pending container.
    await Reflect.get(app, "handleReloadCommand").call(app);
    expect(transcript()).toContain("$ earlier (exit 1)");

    const running = new pi.BashExecutionComponent("live", ui);
    try {
      running.appendOutput("live output\n1\n2\n3\n4\n5\n");
      pending.addChild(running);
      const id = history.appendCompaction("summary", null, 100);
      const entry = history.getEntry(id);
      const handleEvent = Reflect.get(app, "handleEvent").bind(app);
      await handleEvent({ type: "entry_appended", entry });
      expect(transcript()).toMatch(/\[compaction\].*\$ earlier \(exit 1\).*\$ live \(running\)/s);
      expect(transcript()).not.toContain("live output");
      terminal.input("\x0f");
      expect(transcript()).toContain("live output");
      await handleEvent({
        type: "compaction_end",
        result: entry,
        reason: "threshold",
        aborted: false,
        willRetry: false,
      });
      expect(transcript()).toContain("live output");
      expect(pending.render(80)).toEqual([]);
      terminal.input("\x0f");
      expect(transcript()).toContain("$ live (running)");
      expect(transcript()).not.toContain("live output");
    } finally {
      running.setComplete(0, false);
    }
    expect(transcript()).toContain("$ earlier (exit 1)");
    expect(transcript()).toContain("▸ $ live  (ctrl+o to expand)");
    chat.addChild(earlier);
    chat.addChild(running);
    expect(transcript().match(/\$ earlier/g)).toHaveLength(1);
    expect(transcript().match(/\$ live/g)).toHaveLength(1);
    await Reflect.get(app, "rebuildChatFromMessages").call(app);
    expect(transcript()).not.toContain("$ earlier");
    expect(transcript()).not.toContain("$ live");
  } finally {
    app.stop("resume-hint");
    await runtime.dispose();
    vi.unstubAllEnvs();
  }
});
