import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DefaultResourceLoader,
  type ExtensionCommandContext,
  type ExtensionContext,
  ExtensionRunner,
  initTheme,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test } from "vitest";
import { registerRuntimeBuilderContract } from "../../../test/runtime-builder-contract.js";
import { createProgressTheme } from "./progress-theme.js";

initTheme("dark");

const { packageRoot, loadBuilder } = registerRuntimeBuilderContract({
  packageId: "pi-progress",
  forbiddenEagerInputs: ["src/progress-settings-ui.ts"],
  forbiddenEagerExternals: [],
});

test("generated runtime is loadable by Pi's Jiti resource loader", async () => {
  const builder = await loadBuilder();
  const buildRoot = await mkdtemp(join(packageRoot, ".pi-progress-build-test-"));
  let root: string | undefined;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  try {
    root = await mkdtemp(join(tmpdir(), "pi-progress-lifecycle-"));
    const agentDir = join(root, "agent");
    const output = join(buildRoot, "dist");
    const metadata = await builder.buildRuntime({ outputDirectory: output });
    assert.equal(builder.validateEagerGraph(metadata).eagerInputs.has("/src/progress-settings-ui.ts"), false);
    assert.ok(
      Object.values(metadata.outputs ?? {}).some((chunk) => chunk.entryPoint === "src/progress-settings-ui.ts"),
    );
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(agentDir, "pi-progress.json"),
      JSON.stringify({ blockedStyle: { icon: "◆", color: "thinkingHigh" } }),
    );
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
    assert.deepEqual([...(extension?.tools.keys() ?? [])], ["update_progress", "get_progress"]);
    assert.deepEqual([...(extension?.commands.keys() ?? [])], ["progress"]);
    assert.ok(extension?.handlers.has("session_start"));
    assert.equal(extension.handlers.has("context"), false);
    assert.ok(extension?.handlers.has("session_tree"));
    assert.ok(extension?.handlers.has("session_shutdown"));

    const widgets: Array<{ key: string; content: unknown }> = [];
    const notifications: Array<{ message: string; type: string | undefined }> = [];
    const sessionManager = SessionManager.inMemory(root);
    const theme = createProgressTheme();
    const ctx = {
      mode: "tui",
      hasUI: true,
      sessionManager,
      isIdle: () => true,
      ui: {
        theme,
        setWidget(key: string, content: unknown) {
          widgets.push({ key, content });
        },
        notify(message: string, type?: string) {
          notifications.push({ message, type });
        },
      },
    } as unknown as ExtensionContext;
    await emit(extension.handlers, "session_start", ctx);
    assert.deepEqual(widgets.at(-1), { key: "progress", content: undefined });
    assert.deepEqual(notifications, []);

    const runner = new ExtensionRunner(loaded.extensions, loaded.runtime, root, sessionManager, {} as never);
    runner.setUIContext(ctx.ui, "tui");
    const tool = extension.tools.get("update_progress");
    assert.ok(tool);
    assert.equal(
      tool.definition.promptSnippet,
      "Show users what has been done, what is happening now, and what is planned next",
    );
    assert.match(tool.definition.description, /empty steps array only to intentionally clear/u);
    assert.ok(
      tool.definition.promptGuidelines?.includes(
        "Progress reporting does not prescribe the workflow or require tool calls before work or replies.",
      ),
    );
    const updated = await tool.definition.execute(
      "generated-progress",
      { steps: [{ text: "Verify generated runtime — waiting for approval", status: "blocked" }] },
      undefined,
      undefined,
      runner.createToolContext("generated-progress", undefined),
    );
    assert.deepEqual(updated.details, {
      version: 5,
      steps: [{ text: "Verify generated runtime — waiting for approval", status: "blocked" }],
    });
    sessionManager.appendMessage({
      role: "toolResult",
      toolCallId: "generated-progress",
      toolName: "update_progress",
      content: updated.content,
      details: updated.details,
      isError: false,
      timestamp: 0,
    });
    const read = extension.tools.get("get_progress");
    assert.ok(read);
    const result = await read.definition.execute(
      "read-progress",
      {},
      undefined,
      undefined,
      runner.createToolContext("read-progress", undefined),
    );
    assert.deepEqual(result.content, [
      {
        type: "text",
        text: JSON.stringify({
          steps: [{ text: "Verify generated runtime — waiting for approval", status: "blocked" }],
        }),
      },
    ]);
    const widget = widgets.at(-1)?.content as Parameters<ExtensionContext["ui"]["setWidget"]>[1];
    assert.ok(typeof widget === "function");
    const component = widget({ terminal: { rows: 36 }, requestRender() {} } as unknown as TUI, theme);
    assert.deepEqual(component.render(100), [
      theme.fg("borderMuted", "─") +
        " " +
        theme.fg("muted", "▾ Progress · ◆ 1 blocked · 0/1 complete") +
        " " +
        theme.fg("borderMuted", "─".repeat(58)),
      theme.fg("thinkingHigh", "◆ ") + theme.fg("thinkingHigh", "Verify generated runtime — waiting for approval"),
    ]);
    const command = extension.commands.get("progress");
    assert.ok(command);
    // Exercise the emitted menu's lazy import through Pi's Jiti-loaded runtime.
    const choices = ["Status", "Back", "Settings", "Close"];
    const dialogs: { title: string; options: string[] }[] = [];
    let rpcCustomCalls = 0;
    const rpcCtx = {
      ...ctx,
      mode: "rpc",
      ui: {
        ...ctx.ui,
        custom: () => {
          rpcCustomCalls++;
          throw new Error("RPC cannot mount a TUI screen");
        },
        select: async (title: string, options: string[]) => {
          dialogs.push({ title, options });
          return choices.shift();
        },
      },
    } as unknown as ExtensionCommandContext;
    await command.handler("", rpcCtx);
    assert.equal(choices.length, 0);
    assert.equal(dialogs.length, 4);
    assert.match(dialogs[1]?.title ?? "", /Progress Status/u);
    await command.handler("settings", rpcCtx);
    assert.equal(rpcCustomCalls, 0);
    assert.deepEqual(
      notifications,
      Array(2).fill({
        message: `Edit settings manually: ${join(agentDir, "pi-progress.json")}; then /reload.`,
        type: "info",
      }),
    );
    const screen = createTuiHarness({ width: 80 });
    Object.assign(ctx.ui, { custom: screen.custom });
    const settingsCommand = command.handler("settings", ctx as ExtensionCommandContext);
    try {
      await screen.waitForOpen();
      const settingsFrame = screen.render();
      for (let index = 0; index < 3; index++) screen.press("tui.select.down");
      screen.press("tui.select.confirm");
      screen.type("25");
      const itemLimitFrame = screen.render();
      screen.press("ctrl+c");
      await settingsCommand;
      assert.equal(settingsFrame[0], "─".repeat(80));
      assert.equal(settingsFrame.at(-1), "─".repeat(80));
      assert.match(itemLimitFrame.join("\n"), /Visible item limit/u);
      assert.match(itemLimitFrame.join("\n"), /> 25/u);
    } finally {
      screen.dispose();
      await settingsCommand;
    }
    await command.handler("clear", ctx as ExtensionCommandContext);
    assert.deepEqual(widgets.at(-1), { key: "progress", content: undefined });
    assert.deepEqual(notifications.at(-1), {
      message: "Progress widget cleared. Saved progress is unchanged.",
      type: "info",
    });
    const cleared = await tool.definition.execute(
      "generated-progress-clear",
      { steps: [] },
      undefined,
      undefined,
      runner.createToolContext("generated-progress-clear", undefined),
    );
    assert.deepEqual(cleared.details, { version: 5, steps: [] });
    assert.deepEqual(widgets.at(-1), { key: "progress", content: undefined });

    await emit(extension.handlers, "session_shutdown", ctx);
    assert.deepEqual(widgets.at(-1), { key: "progress", content: undefined });
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    await rm(buildRoot, { force: true, recursive: true });
    if (root) await rm(root, { force: true, recursive: true });
  }
});

async function emit(
  handlers: Map<string, Array<(...args: unknown[]) => Promise<unknown>>>,
  event: string,
  ctx: ExtensionContext,
): Promise<void> {
  for (const handler of handlers.get(event) ?? []) await handler({}, ctx);
}
