import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { AgentSessionRuntime, InteractiveMode } from "@earendil-works/pi-coding-agent";
import type { Terminal } from "@earendil-works/pi-tui";
import { test, vi } from "vitest";
import type { ChildRequest, ChildResult } from "../src/types.js";

function memoryTerminal() {
  const esc = "\x1b";
  const screenRow = new RegExp(String.raw`${esc}\[(\d+);1H${esc}\[2K`, "gu");
  const rows = new Map<number, string>();
  let handleInput: (data: string) => void = () => undefined;
  let handleResize: () => void = () => undefined;
  let width = 80;
  const terminal: Terminal = {
    get columns() {
      return width;
    },
    rows: 48,
    kittyProtocolActive: false,
    start(input, resize) {
      handleInput = input;
      handleResize = resize;
    },
    stop() {},
    async drainInput() {},
    write(data) {
      if (data.includes("\x1b[2J")) rows.clear();
      const lines = [...data.matchAll(screenRow)];
      for (const [index, match] of lines.entries()) {
        const text = data.slice(match.index + match[0].length, lines[index + 1]?.index);
        rows.set(Number(match[1]), stripVTControlCharacters(text));
      }
    },
    moveBy() {},
    hideCursor() {},
    showCursor() {},
    clearLine() {},
    clearFromCursor() {},
    clearScreen() {},
    setTitle() {},
    setProgress() {},
    setProgramStatus() {},
  };
  return {
    terminal,
    input: (data: string) => handleInput(data),
    resize(columns: number) {
      width = columns;
      handleResize();
    },
    screen: () => [...rows.values()].join("\n"),
    clickMarker(matcher: RegExp) {
      for (const [y, line] of rows) {
        if (!matcher.test(line)) continue;
        const x = line.search(/[▸▾]/u) + 1;
        assert.ok(x > 0);
        handleInput(`\x1b[<0;${x};${y}M`);
        handleInput(`\x1b[<0;${x};${y}m`);
        return;
      }
      assert.fail(`Missing activity line: ${matcher}`);
    },
  };
}

test("Pi repaints a single codemode-spawned activity anchor while the parent is idle", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-subagents-activity-host-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  vi.stubEnv("PI_OFFLINE", "1");
  vi.resetModules();
  const child = Promise.withResolvers<ChildResult>();
  const request = Promise.withResolvers<ChildRequest>();
  const result: ChildResult = { state: "completed", result: "Final child answer.", limitations: [], truncated: false };
  const display = memoryTerminal();
  let host: AgentSessionRuntime | undefined;
  let interactive: InteractiveMode | undefined;
  try {
    await writeFile(join(directory, "pi-subagents.json"), '{"showWidget":false}');
    const fixturePath = join(directory, "activity-fixture.ts");
    const entrypoint = resolve("packages/pi-subagents/dist/index.ts");
    vi.stubGlobal("__piSubagentsActivityHostFixture", {
      now: () => 123,
      runChild: (childRequest: ChildRequest) => {
        request.resolve(childRequest);
        childRequest.signal.addEventListener("abort", () => child.resolve(result), { once: true });
        return child.promise;
      },
    });
    await writeFile(
      fixturePath,
      `import subagents from ${JSON.stringify(entrypoint)};
export default (pi) => subagents(pi, globalThis.__piSubagentsActivityHostFixture);`,
    );
    const [pi, ai] = await Promise.all([import("@earendil-works/pi-coding-agent"), import("@earendil-works/pi-ai")]);
    const provider = ai.fauxProvider({ provider: "activity-fixture", tokensPerSecond: 0 });
    let completionInput = "";
    provider.setResponses([
      ai.fauxAssistantMessage([
        ai.fauxToolCall("codemode", {
          code: `try { await tools.subagent_spawn({ task: " " }); } catch {}
text(await tools.subagent_spawn({ task: "Child task", tools: [], provider: "openai", model: "gpt-5.2" }));`,
        }),
      ]),
      ai.fauxAssistantMessage("Parent idle."),
      (context) => {
        completionInput = JSON.stringify(context.messages);
        return ai.fauxAssistantMessage("Parent received completion.");
      },
    ]);
    const models = await pi.ModelRuntime.create({
      credentials: new ai.InMemoryCredentialStore(),
      modelsPath: null,
      modelsStorePath: join(directory, "models-store.json"),
      refreshOnCreate: false,
    });
    models.registerNativeProvider(provider.provider);
    const sessionManager = pi.SessionManager.inMemory(directory);
    host = await pi.createAgentSessionRuntime(
      async ({ cwd, agentDir }) => {
        const services = await pi.createAgentSessionServices({
          cwd,
          agentDir,
          modelRuntime: models,
          settingsManager: pi.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }),
          resourceLoaderOptions: {
            noExtensions: true,
            noSkills: true,
            noPromptTemplates: true,
            noThemes: true,
            noContextFiles: true,
            additionalExtensionPaths: ["builtin:codemode", fixturePath],
            extensionFactories: [
              { name: "codemode", builtin: true, factory: pi.createCodemodeExtension({ mode: "on", models: false }) },
            ],
          },
        });
        return {
          ...(await pi.createAgentSessionFromServices({
            services,
            sessionManager,
            model: provider.getModel(),
            tools: ["codemode", "subagent_*"],
          })),
          services,
          diagnostics: services.diagnostics,
        };
      },
      { cwd: directory, agentDir: directory, sessionManager },
    );
    const parent = host.session;
    interactive = new pi.InteractiveMode(host, {
      tuiMode: "fullscreen",
      terminal: display.terminal,
      initialThemeSetting: "dark",
    });
    await interactive.init();
    await parent.prompt("Start a child job.");
    assert.equal(parent.isIdle, true);
    assert.equal(provider.state.callCount, 2);
    const anchor = () =>
      sessionManager
        .getEntries()
        .filter((entry) => entry.type === "custom" && entry.customType === "pi-subagents-activity");
    assert.equal(
      anchor().length,
      1,
      JSON.stringify(parent.messages.filter((message) => message.role === "toolResult")),
    );
    const { onActivity } = await request.promise;
    assert.ok(onActivity);
    await vi.waitFor(() => assert.match(display.screen(), /▸ Subagent.*running/u));
    display.clickMarker(/▸ Subagent.*running/u);
    onActivity({ type: "message_start", message: { role: "assistant" } });
    onActivity({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "First activity frame" },
    });
    await vi.waitFor(() => assert.match(display.screen(), /▸ First activity frame/u));
    display.clickMarker(/▸ First activity frame/u);
    onActivity({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: " plus delta" },
    });
    onActivity({
      type: "tool_execution_start",
      toolCallId: "tool-read",
      toolName: "read",
      args: { path: "fixture.txt" },
    });
    onActivity({
      type: "tool_execution_end",
      toolCallId: "tool-read",
      toolName: "read",
      isError: false,
      result: { content: [{ type: "text", text: "Visible tool result" }] },
    });
    await vi.waitFor(() => assert.match(display.screen(), /▾ First activity frame plus delta/u));
    display.input("\u000f");
    display.input("\u000f");
    await vi.waitFor(() => assert.match(display.screen(), /▸ Subagent.*running/u));
    display.clickMarker(/▸ Subagent.*running/u);
    await vi.waitFor(() => assert.match(display.screen(), /▾ First activity frame plus delta/u));
    display.input("z");
    await vi.waitFor(() => assert.match(display.screen(), /^\s*z\s*$/mu));
    display.resize(44);
    await vi.waitFor(() => assert.match(display.screen(), /▾ Subagent.*running.*─/u));
    assert.match(display.screen(), /▸ read.*completed/u);
    assert.equal(provider.state.callCount, 2);
    assert.equal(anchor().length, 1);
    assert.doesNotMatch(JSON.stringify(sessionManager.getEntries()), /First activity frame|Visible tool result/u);
    child.resolve(result);
    await vi.waitFor(() => assert.equal(provider.state.callCount, 3));
    await parent.waitForIdle();
    await vi.waitFor(() => assert.match(display.screen(), /▾ Subagent.*completed/u));
    assert.match(completionInput, /Final child answer/u);
    assert.doesNotMatch(completionInput, /First activity frame|Visible tool result/u);
    assert.equal(anchor().length, 1);
    assert.equal(
      parent.messages.filter((message) => message.role === "custom" && message.customType === "pi-subagents-completion")
        .length,
      1,
    );
    onActivity({ type: "tool_execution_start", toolCallId: "late-tool", toolName: "late-tool" });
    assert.doesNotMatch(display.screen(), /late-tool/u);

    display.resize(80);
    const command = parent.prompt("/subagents");
    await vi.waitFor(() => assert.match(display.screen(), /(?:→|›) Jobs/u));
    display.input("\r");
    await vi.waitFor(() => assert.match(display.screen(), /Subagent Jobs/u));
    display.input("\r");
    await vi.waitFor(() => assert.match(display.screen(), /(?:→|›) Activity/u));
    display.input("\r");
    await vi.waitFor(() => assert.match(display.screen(), /→ ▾ First activity frame plus delta/u));
    display.input("\u001b[B");
    display.input("\r");
    await vi.waitFor(() => assert.match(display.screen(), /Visible tool result/u));
    display.input("\u0003");
    await command;
    await vi.waitFor(() => assert.doesNotMatch(display.screen(), /→ ▾ read/u));

    const originalUserMessage = sessionManager
      .getBranch()
      .find((entry) => entry.type === "message" && entry.message.role === "user");
    assert.ok(originalUserMessage);
    await parent.navigateTree(originalUserMessage.id, { summarize: false });
    await vi.waitFor(() => assert.doesNotMatch(display.screen(), /Subagent · job_/u));
    assert.equal(anchor().length, 1);
  } finally {
    try {
      await host?.dispose();
    } finally {
      interactive?.stop("resume-hint");
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  }
});
