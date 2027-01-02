import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DefaultResourceLoader,
  ExtensionRunner,
  type ExtensionUIContext,
  initTheme,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { createRpcHarness } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import { listFiles, registerRuntimeBuilderContract } from "../../../test/runtime-builder-contract.js";
import { builtinTool, createMockContext, extensionTool } from "../../../test/support.js";
import { createPlanPaneHost } from "./plan-pane-support.js";
import { nativeTool } from "./tool-exposure-support.js";

const { packageRoot, loadBuilder } = registerRuntimeBuilderContract({
  packageId: "pi-plan-mode",
  forbiddenEagerInputs: [
    "src/interactive-ui.ts",
    "src/active-implementation-menu.ts",
    "src/plan-export-screen.ts",
    "src/plan-action-menus.ts",
    "src/plan-launch-menu.ts",
    "src/saved-plan-menu.ts",
    "src/settings-menu.ts",
  ],
  forbiddenEagerExternals: ["@narumitw/pi-tui-kit"],
  allowedEagerExternals: [
    "@narumitw/pi-tui-kit/editor-status-widget",
    "@narumitw/pi-tui-kit/fullscreen-layout",
    "@narumitw/pi-tui-kit/input-guard",
    "@narumitw/pi-tui-kit/key-overlap",
    "@narumitw/pi-tui-kit/key-syntax",
    "@narumitw/pi-tui-kit/terminal-document",
    "@narumitw/pi-tui-kit/terminal-text",
  ],
});

test("generated interactive UI stays loadable with a lazy external questionnaire", async () => {
  const builder = await loadBuilder();
  const root = await mkdtemp(join(packageRoot, ".pi-plan-mode-build-test-"));
  try {
    const output = join(root, "dist");
    const metadata = await builder.buildRuntime({ outputDirectory: output });
    const interactiveUiPath = (await listFiles(output)).find((path) =>
      /^chunks\/interactive-ui-[A-Z0-9]+\.ts$/u.test(path),
    );
    assert.ok(interactiveUiPath, "generated runtime must include its lazy interactive UI chunk");
    const interactiveUi = await import(
      `${pathToFileURL(join(output, interactiveUiPath)).href}?test=${crypto.randomUUID()}`
    );
    assert.equal(typeof interactiveUi.showReadyPlanMenu, "function");
    const kitImports = Object.values(metadata.outputs ?? {})
      .flatMap((chunk) => chunk.imports ?? [])
      .filter((imported) => imported.path === "@narumitw/pi-tui-kit");
    assert.ok(kitImports.length > 0, "generated runtime must import Pi TUI Kit");
    assert.ok(
      kitImports.every((imported) => imported.external),
      "Pi TUI Kit must remain external",
    );
    assert.ok(
      kitImports.some((imported) => imported.kind === "dynamic-import"),
      "the questionnaire runner must remain a first-use import",
    );
    const floatingChunks = Object.entries(metadata.outputs ?? {}).filter(([, chunk]) =>
      chunk.imports?.some(({ path, external }) => path === "@narumitw/pi-tui-kit/floating-frame" && external),
    );
    assert.equal(floatingChunks.length, 1);
    assert.match(floatingChunks[0]?.[0] ?? "", /\/chunks\/floating-plan-pane-[A-Z0-9]+\.ts$/u);
    const eager = builder.validateEagerGraph(metadata);
    assert.ok(![...eager.eagerInputs].some((path) => path.endsWith("src/floating-plan-pane.ts")));
    assert.equal(eager.eagerOutputs.has(floatingChunks[0][0]), false);
    assert.ok(
      [...eager.eagerOutputs].some((path) =>
        metadata.outputs?.[path]?.imports?.some(
          (entry) => entry.external && entry.path === "@narumitw/pi-tui-kit/input-guard",
        ),
      ),
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("generated runtime validation rejects an import into a sibling source tree", async () => {
  const builder = await loadBuilder();
  const root = await mkdtemp(join(packageRoot, ".pi-plan-mode-build-test-"));
  try {
    const output = join(root, "dist");
    await builder.buildRuntime({ outputDirectory: output });
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "index.ts"), "export {};\n");
    await appendFile(join(output, "index.ts"), '\nimport "../src/index.ts";\n');
    await assert.rejects(
      builder.validateGeneratedFiles(output),
      /Generated relative import has no exact runtime target: \.\.\/src\/index\.ts/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("generated runtime is loadable by Pi's Jiti resource loader", async () => {
  const builder = await loadBuilder();
  const root = await mkdtemp(join(packageRoot, ".pi-plan-mode-build-test-"));
  const agentDir = join(root, "agent");
  const output = join(root, "dist");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  let runner: ExtensionRunner | undefined;
  let host: ReturnType<typeof createPlanPaneHost> | undefined;
  try {
    await builder.buildRuntime({ outputDirectory: output });
    await mkdir(agentDir, { recursive: true });
    process.env.PI_CODING_AGENT_DIR = agentDir;
    const loader = new DefaultResourceLoader({
      cwd: root,
      agentDir,
      settingsManager: SettingsManager.inMemory({}),
      additionalExtensionPaths: [join(output, "index.ts")],
    });
    await loader.reload();
    const loaded = loader.getExtensions();
    assert.deepEqual(loaded.errors, []);
    assert.equal(loaded.extensions.length, 1);
    const extension = loaded.extensions[0];
    assert.ok(extension?.commands.has("plan"));
    assert.ok(extension?.handlers.has("session_start"));
    assert.ok(extension?.handlers.has("session_shutdown"));

    let activeTools = ["read", "write", "plan_mode_question", "plan_mode_complete"];
    const sessionManager = {
      getSessionId: () => "generated-plan-mode",
      getSessionName: () => undefined,
      getSessionFile: () => undefined,
      getBranch: () => [],
      getEntries: () => [],
    };
    runner = new ExtensionRunner(loaded.extensions, loaded.runtime, root, sessionManager as never, {} as never);
    runner.bindCore(
      {
        sendMessage: () => undefined,
        sendUserMessage: () => undefined,
        appendEntry: () => undefined,
        setSessionName: () => undefined,
        getSessionName: () => undefined,
        setLabel: () => undefined,
        getActiveTools: () => [...activeTools],
        getAllTools: () => [
          builtinTool("read"),
          builtinTool("write"),
          nativeTool("mcp__docs__read", "deferred"),
          extensionTool("plan_mode_question"),
          extensionTool("plan_mode_complete"),
        ],
        setActiveTools: (names: string[]) => {
          activeTools = [...names];
        },
        refreshTools: () => undefined,
        getCommands: () => [],
        setModel: async () => true,
        getThinkingLevel: () => "off",
        setThinkingLevel: () => undefined,
      } as never,
      {
        getModel: () => undefined,
        getScopedModels: () => [],
        isIdle: () => true,
        isProjectTrusted: () => true,
        getSignal: () => undefined,
        waitForIdle: async () => undefined,
        abort: () => undefined,
        hasPendingMessages: () => false,
        shutdown: () => undefined,
        getContextUsage: () => undefined,
        compact: () => undefined,
        getSystemPrompt: () => "",
        getSystemPromptOptions: () => ({ cwd: root }),
      } as never,
    );
    const mockContext = createMockContext({
      mode: "tui",
      hasUI: true,
      cwd: root,
      sessionManager,
    });
    runner.setUIContext((mockContext.ctx as { ui: never }).ui, "tui");
    const errors: unknown[] = [];
    runner.onError((error) => errors.push(error));
    await runner.emit({ type: "session_start", reason: "startup" });
    const command = runner.getCommand("plan");
    assert.ok(command);
    const rpc = createRpcHarness([
      { kind: "select", response: "Plan policy tools (Automatic safe built-ins)" },
      { kind: "select", response: "[ ] mcp__docs__read" },
      { kind: "select", response: undefined },
    ]);
    const rpcContext = createMockContext({ mode: "rpc", hasUI: true, cwd: root, sessionManager, ...rpc.ui });
    runner.setUIContext((rpcContext.ctx as { ui: never }).ui, "rpc");
    await command.handler("settings", runner.createCommandContext());
    rpc.assertConsumed();
    assert.deepEqual(JSON.parse(await readFile(join(agentDir, "pi-plan-mode.json"), "utf8")).defaultPlanTools, [
      "read",
      "mcp__docs__read",
    ]);
    initTheme("dark");
    host = createPlanPaneHost();
    const { ui } = mockContext.ctx as { ui: ExtensionUIContext };
    const terminal = host;
    runner.setUIContext(
      {
        ...ui,
        setWidget: host.setWidget,
        custom: (factory, options) =>
          options?.overlay ? terminal.custom(factory, options) : ui.custom(factory, options),
        onTerminalInput: (listener) => terminal.host.addInputListener(listener),
      },
      "tui",
    );
    await command.handler("start", runner.createCommandContext());
    assert.doesNotMatch(host.render().map(stripTerminalSequences).join("\n"), /│|No completed plan yet/u);
    const template = (await readFile(join(packageRoot, "templates/plan.md"), "utf8")).replace(/\r\n/g, "\n").trimEnd();
    const messages = await runner.emitContext([]);
    const contract = messages.find(
      (message) => message.role === "custom" && message.customType === "plan-mode-transition",
    );
    assert.ok(contract?.role === "custom" && typeof contract.content === "string");
    assert.ok(contract.content.includes(`<plan_template>\n${template}\n</plan_template>`));
    const complete = runner.getToolDefinition("plan_mode_complete");
    assert.ok(complete);
    const signal = new AbortController().signal;
    await complete.execute(
      "complete-generated-plan",
      { plan: "# Plan\n\nGenerated-runtime fix." },
      signal,
      undefined,
      runner.createToolContext("complete-generated-plan", signal),
    );
    await runner.emit({ type: "agent_settled", aborted: false });
    assert.match(host.render().map(stripTerminalSequences).join("\n"), /│.*Generated-runtime fix/u);
    const dividerColumn = () => stripTerminalSequences(host?.render()[0] ?? "").indexOf("│") + 1;
    assert.equal(dividerColumn(), 55);
    host.send("\u001b[<0;55;4M");
    host.send("\u001b[<32;56;4M");
    assert.equal(dividerColumn(), 56);
    host.send("\u001b[<0;56;4m");
    await runner.emit({ type: "session_shutdown", reason: "reload" });
    const settingsPath = join(agentDir, "pi-plan-mode.json");
    const saved = JSON.parse(await readFile(settingsPath, "utf8"));
    assert.deepEqual(saved, { defaultPlanTools: ["read", "mcp__docs__read"], planPaneWidthRatio: 44 / 99 });

    await writeFile(settingsPath, JSON.stringify({ ...saved, planPane: "floating" }));
    await runner.emit({ type: "session_start", reason: "reload" });
    await command.handler("start", runner.createCommandContext());
    await complete.execute(
      "complete-floating-plan",
      { plan: "# Floating generated plan\n\nGenerated lazy preview." },
      signal,
      undefined,
      runner.createToolContext("complete-floating-plan", signal),
    );
    await vi.waitFor(
      () => assert.match(terminal.render().map(stripTerminalSequences).join("\n"), /Generated lazy preview/u),
      { timeout: 1_000 },
    );
    const overlay = terminal.overlays.at(-1);
    assert.ok(overlay);
    assert.ok(overlay.getBounds());
    assert.equal(terminal.host.getFocusedComponent(), terminal.editor);
    terminal.send("\x1b[21~");
    assert.equal(overlay.isFocused(), true);
    terminal.send("\x03");
    assert.equal(terminal.host.getFocusedComponent(), terminal.editor);
    await runner.emit({ type: "session_shutdown", reason: "quit" });
    assert.equal(terminal.closes, 1);
    assert.deepEqual(errors, []);
  } finally {
    try {
      await runner?.emit({ type: "session_shutdown", reason: "quit" });
    } finally {
      host?.stop();
      if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
      await rm(root, { force: true, recursive: true });
    }
  }
});
