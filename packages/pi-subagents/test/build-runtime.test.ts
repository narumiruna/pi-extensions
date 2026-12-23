import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  CustomMessageComponent,
  DefaultResourceLoader,
  initTheme,
  SettingsManager,
  ToolExecutionComponent,
} from "@earendil-works/pi-coding-agent";
import { getKeybindings, KeybindingsManager, setKeybindings, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { afterAll, describe, test } from "vitest";
import { type BuildMetadata, registerRuntimeBuilderContract } from "../../../test/runtime-builder-contract.js";
import { createMockContext } from "../../../test/support.js";
import { installFakePi } from "./child-process-fixture.js";
import { createLoaderQueue } from "./loader-queue.js";

const { packageRoot, loadBuilder } = registerRuntimeBuilderContract({
  packageId: "pi-subagents",
  forbiddenEagerInputs: [
    "src/menu.ts",
    "src/settings-ui.ts",
    "src/spawn-implementation.ts",
    "src/process.ts",
    "src/rpc-line-decoder.ts",
    "src/resource-attachments.ts",
    "src/skill-attachments.ts",
    "src/child-communication-tools.ts",
    "src/child-readiness.ts",
  ],
  forbiddenEagerExternals: ["@narumitw/pi-tui-kit"],
  allowedEagerExternals: [
    "@narumitw/pi-tui-kit/editor-status-widget",
    "@narumitw/pi-tui-kit/editor-status-publisher",
    "@narumitw/pi-tui-kit/editor-status-view",
    "@narumitw/pi-tui-kit/editor-status-collection",
    "@narumitw/pi-tui-kit/terminal-document",
  ],
  entries: {
    index: "src/index.ts",
    "spawn-implementation": "src/spawn-implementation.ts",
    "child-communication-bridge": "src/child-communication-bridge.ts",
    "child-readiness-probe": "src/child-readiness-probe.ts",
  },
});

const childBridgeSource = "src/child-communication-bridge.ts";
const childReadinessSource = "src/child-readiness-probe.ts";

function validMetadata(): BuildMetadata {
  return {
    outputs: {
      "dist/index.js": {
        entryPoint: "src/index.ts",
        imports: [
          { path: "dist/chunks/shared.js", kind: "import-statement" },
          {
            path: "@earendil-works/pi-coding-agent",
            kind: "import-statement",
            external: true,
          },
        ],
        inputs: { "src/index.ts": {}, "src/subagents.ts": {} },
      },
      "dist/spawn-implementation.js": {
        entryPoint: "src/spawn-implementation.ts",
        imports: [],
        inputs: { "src/process.ts": {} },
      },
      "dist/child-communication-bridge.js": {
        entryPoint: childBridgeSource,
        imports: [{ path: "dist/chunks/shared.js", kind: "import-statement" }],
        inputs: { [childBridgeSource]: {} },
      },
      "dist/child-readiness-probe.js": {
        entryPoint: childReadinessSource,
        imports: [{ path: "dist/chunks/shared.js", kind: "import-statement" }],
        inputs: { [childReadinessSource]: {} },
      },
      "dist/chunks/shared.js": {
        imports: [],
        inputs: { "src/broker-credentials.ts": {} },
      },
    },
  };
}

test("eager graph validation keeps child-only entries separate and packages external", async () => {
  const builder = await loadBuilder();
  assert.doesNotThrow(() => builder.validateEagerGraph(validMetadata()));

  const eagerBridge = validMetadata();
  requireOutput(eagerBridge, "dist/index.js").inputs = {
    "src/index.ts": {},
    [childBridgeSource]: {},
  };
  assert.throws(
    () => builder.validateEagerGraph(eagerBridge),
    /Child-process entry is eager: src\/child-communication-bridge\.ts/u,
  );

  const eagerReadiness = validMetadata();
  requireOutput(eagerReadiness, "dist/index.js").inputs = {
    "src/index.ts": {},
    [childReadinessSource]: {},
  };
  assert.throws(
    () => builder.validateEagerGraph(eagerReadiness),
    /Child-process entry is eager: src\/child-readiness-probe\.ts/u,
  );

  const eagerChord = validMetadata();
  requireOutput(eagerChord, "dist/index.js").imports?.push({
    path: "@earendil-works/chord",
    kind: "import-statement",
    external: true,
  });
  assert.throws(() => builder.validateEagerGraph(eagerChord), /Eager external dependency: @earendil-works\/chord/u);

  const bundledDependency = validMetadata();
  requireOutput(bundledDependency, "dist/index.js").inputs = {
    "node_modules/example/index.js": {},
  };
  assert.throws(() => builder.validateEagerGraph(bundledDependency), /Bundled package input: .*node_modules\/example/u);

  const foreignSource = validMetadata();
  requireOutput(foreignSource, "dist/index.js").inputs = { "../other-package/src/index.ts": {} };
  assert.throws(() => builder.validateEagerGraph(foreignSource), /Bundled non-package source/u);

  const reachableBridge = validMetadata();
  requireOutput(reachableBridge, "dist/child-communication-bridge.js").inputs = {};
  requireOutput(reachableBridge, "dist/index.js").imports?.push({
    path: "dist/child-communication-bridge.js",
    kind: "import-statement",
  });
  assert.throws(() => builder.validateEagerGraph(reachableBridge), /Child-process entry is reachable/u);

  const missingBridge = validMetadata();
  delete missingBridge.outputs?.["dist/child-communication-bridge.js"];
  assert.throws(() => builder.validateEagerGraph(missingBridge), /no src\/child-communication-bridge.ts entrypoint/u);

  const missingReadiness = validMetadata();
  delete missingReadiness.outputs?.["dist/child-readiness-probe.js"];
  assert.throws(() => builder.validateEagerGraph(missingReadiness), /no src\/child-readiness-probe.ts entrypoint/u);
});

test("the generated lazy spawn implementation keeps both child entry URLs alongside it", async () => {
  const builder = await loadBuilder();
  const root = await mkdtemp(join(packageRoot, ".pi-subagents-build-test-"));
  try {
    const output = join(root, "dist");
    const metadata = await builder.buildRuntime({ outputDirectory: output });
    const { eagerInputs } = builder.validateEagerGraph(metadata);
    assert.equal(eagerInputs.has("/src/process.ts"), false);
    assert.equal(eagerInputs.has("/src/resource-attachments.ts"), false);
    const mainSource = await readFile(join(output, "index.ts"), "utf8");
    assert.match(mainSource, /import\("\.\/spawn-implementation\.ts"\)/u);
    const spawnPath = join(output, "spawn-implementation.ts");
    const spawnSource = await readFile(spawnPath, "utf8");
    assert.match(spawnSource, /new URL\("\.\/child-communication-bridge\.ts", import\.meta\.url\)/u);
    assert.match(spawnSource, /new URL\("\.\/child-readiness-probe\.ts", import\.meta\.url\)/u);
    await writeFile(spawnPath, spawnSource.replaceAll('"./child-readiness-probe.ts"', '"./wrong-probe.ts"'));
    await assert.rejects(
      builder.validateGeneratedFiles(output),
      /does not reference the generated child readiness probe/u,
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

// Memoize prerequisites inside each selectable test, never in a longer setup hook.
describe("generated Jiti entrypoints", { concurrent: false, shuffle: false }, () => {
  let root: string;
  let agentDir: string;
  let output: string;
  let fixtureReady: Promise<void> | undefined;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const loaders = createLoaderQueue();
  const children: Promise<unknown>[] = [];

  function ensureFixture(): Promise<void> {
    fixtureReady ??= (async () => {
      const builder = await loadBuilder();
      root = await mkdtemp(join(packageRoot, ".pi-subagents-build-test-"));
      agentDir = join(root, "agent");
      output = join(root, "dist");
      await builder.buildRuntime({ outputDirectory: output });
      await mkdir(agentDir, { recursive: true });
      process.env.PI_CODING_AGENT_DIR = agentDir;
    })();
    return fixtureReady;
  }

  test("builds the shared Jiti fixture within the test budget", ensureFixture);

  afterAll(async () => {
    // Drain builds, reloads, and child close before deleting paths or restoring the environment.
    await fixtureReady?.catch(() => {});
    await loaders.drain();
    await Promise.allSettled(children);
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (root) await rm(root, { force: true, recursive: true });
  });

  test("Pi's Jiti loader preserves the main extension registrations", async ({ signal }) => {
    await ensureFixture();
    await loaders.run(
      () =>
        new DefaultResourceLoader({
          cwd: root,
          agentDir,
          settingsManager: SettingsManager.inMemory({}),
          additionalExtensionPaths: [join(output, "index.ts")],
        }),
      signal,
      (loader) => {
        const loaded = loader.getExtensions();
        assert.deepEqual(loaded.errors, []);
        assert.equal(loaded.extensions.length, 1);
        const main = loaded.extensions[0];
        assert.ok(main?.handlers.has("session_start"));
        assert.ok(main?.handlers.has("session_shutdown"));
        assert.deepEqual(
          [...(main?.messageRenderers.keys() ?? [])],
          ["pi-subagents-completion", "pi-subagents-message"],
        );
        assert.deepEqual(
          [...(main?.tools.keys() ?? [])],
          ["subagent_spawn", "subagent_inspect", "subagent_cancel", "subagent_wait", "subagent_send"],
        );
        for (const tool of main.tools.values()) {
          assert.equal(typeof tool.definition.renderCall, "function");
          assert.equal(typeof tool.definition.renderResult, "function");
        }
        assert.deepEqual(
          Object.keys(
            (main?.tools.get("subagent_send")?.definition.parameters as { properties?: Record<string, unknown> })
              ?.properties ?? {},
          ),
          ["recipient", "requestId", "message"],
        );
      },
    );
  });

  test.for(["source", "generated"] as const)(
    "%s Jiti spawn validates attachments and uses both child entry URLs without a model",
    async (entry, { signal }) => {
      await ensureFixture();
      const entryDirectory = entry === "source" ? join(packageRoot, "src") : output;
      await loaders.run(
        () =>
          new DefaultResourceLoader({
            cwd: root,
            agentDir,
            settingsManager: SettingsManager.inMemory({}),
            additionalExtensionPaths: [join(entryDirectory, "index.ts")],
          }),
        signal,
        async (loader) => {
          const loaded = loader.getExtensions();
          assert.deepEqual(loaded.errors, []);
          const main = loaded.extensions[0];
          assert.ok(main);
          const spawnTool = main.tools.get("subagent_spawn")?.definition;
          const waitTool = main.tools.get("subagent_wait")?.definition;
          assert.ok(spawnTool?.execute && waitTool?.execute);
          const { ctx } = createMockContext({
            cwd: root,
            mode: "rpc",
            model: { provider: "fixture", id: "model" },
            thinkingLevel: "off",
            isProjectTrusted: () => true,
            modelRegistry: { getRegisteredProviderIds: () => [], getProviderAuthStatus: () => ({ source: "none" }) },
          });
          const previousPackageDirectory = process.env.PI_PACKAGE_DIR;
          const previousDepth = process.env.PI_SUBAGENT_DEPTH;
          process.env.PI_SUBAGENT_DEPTH = "0";
          try {
            const childFiles = ["child-communication-bridge.ts", "child-readiness-probe.ts"].map((file) =>
              join(entryDirectory, file),
            );
            installFakePi(
              root,
              `
import { createRequire } from "node:module";
if (brokerCredentials === "ipc") {
  const { createJiti } = createRequire(${JSON.stringify(import.meta.resolve("@earendil-works/pi-coding-agent"))})("jiti");
  const { childLink, connectMessaging } = await createJiti(import.meta.url).import(${JSON.stringify(join(packageRoot, "src/chord-messaging.ts"))});
  await connectMessaging(childLink());
}
const childFiles = process.argv.flatMap((arg, i) => arg === "-e" ? [process.argv[i + 1]] : []);
if (JSON.stringify(childFiles) !== ${JSON.stringify(JSON.stringify(childFiles))} || !childFiles.every(fs.existsSync)) {
  throw new Error("Invalid child entry paths");
}
async function handle(command) {
  if (command.type !== "prompt") return;
  respond(command);
  event(message("fake child completed"));
  event({ type: "agent_settled" });
}
`,
            );
            for (const handler of main.handlers.get("session_start") ?? []) await handler({}, ctx);
            await assert.rejects(
              spawnTool.execute("invalid", { task: "fixture", skills: ["missing-skill"] }, signal, undefined, ctx),
              /Subagent skill/u,
            );
            const spawn = async () => {
              const result = await spawnTool.execute("spawn", { task: "fixture" }, signal, undefined, ctx);
              const { jobId, state } = result.details as { jobId: string; state: string };
              assert.equal(state, "queued");
              const terminal = await waitTool.execute("wait", { jobId }, signal, undefined, ctx);
              return terminal.details as { state: string; result?: string; error?: string };
            };
            const completed = await spawn();
            assert.equal(completed.state, "completed", completed.error);
            assert.equal(completed.result, "fake child completed");
            await rm(join(root, "pi-core", "fake-pi.mjs"));
            const failed = await spawn();
            assert.equal(failed.state, "failed");
            assert.match(failed.error ?? "", /ENOENT/u);
          } finally {
            try {
              for (const handler of main.handlers.get("session_shutdown") ?? []) await handler({}, ctx);
            } finally {
              if (previousPackageDirectory === undefined) delete process.env.PI_PACKAGE_DIR;
              else process.env.PI_PACKAGE_DIR = previousPackageDirectory;
              if (previousDepth === undefined) delete process.env.PI_SUBAGENT_DEPTH;
              else process.env.PI_SUBAGENT_DEPTH = previousDepth;
            }
          }
        },
      );
    },
  );

  test("generated message renderers use the real host's injected expansion hints", async ({ signal }) => {
    await ensureFixture();
    initTheme("dark", false);
    await loaders.run(
      () =>
        new DefaultResourceLoader({
          cwd: root,
          agentDir,
          settingsManager: SettingsManager.inMemory({}),
          additionalExtensionPaths: [join(output, "index.ts")],
        }),
      signal,
      (loader) => {
        const loaded = loader.getExtensions();
        assert.deepEqual(loaded.errors, []);
        const main = loaded.extensions[0];
        assert.ok(main);
        const previous = getKeybindings();
        const bindings = new KeybindingsManager({
          "app.tools.expand": { defaultKeys: "ctrl+o", description: "Expand tool and message output" },
        });
        setKeybindings(bindings);
        try {
          for (const customType of ["pi-subagents-completion", "pi-subagents-message"]) {
            bindings.setUserBindings({});
            const renderer = main.messageRenderers.get(customType);
            assert.ok(renderer);
            const message = {
              role: "custom" as const,
              customType,
              content: "Private native child body\u0007\u202e",
              display: true,
              timestamp: 0,
            };
            const before = JSON.stringify(message);
            const actions: string[] = [];
            const component = new CustomMessageComponent(message, (value, options, theme) =>
              renderer(
                value,
                {
                  ...options,
                  keyText(action) {
                    actions.push(action);
                    return options.keyText(action);
                  },
                },
                theme,
              ),
            );
            const render = () => stripVTControlCharacters(component.render(100).join("\n"));
            assert.deepEqual(actions, ["app.tools.expand"]);
            assert.match(render(), /Subagent (?:job completion|message)/u);
            assert.match(render(), /\(ctrl\+o to expand\)/u);
            assert.doesNotMatch(render(), /Private native child body/u);

            bindings.setUserBindings({ "app.tools.expand": ["ctrl+shift+o"] });
            component.invalidate();
            assert.match(render(), /ctrl\+shift\+o to expand/u);
            assert.equal(bindings.matches("\u001b[111;6u", "app.tools.expand"), true);

            bindings.setUserBindings({ "app.tools.expand": [] });
            component.invalidate();
            assert.match(render(), /Subagent (?:job completion|message)/u);
            assert.doesNotMatch(render(), /to expand|Private native child body/u);
            const collapsedCalls = actions.length;
            component.setExpanded(true);
            const rawExpanded = component.render(100).join("\n");
            assert.match(stripVTControlCharacters(rawExpanded), /Private native child body/u);
            for (const control of ["\u0007", "\u202e"]) assert.equal(rawExpanded.includes(control), false);
            assert.equal(actions.length, collapsedCalls);
            for (const width of [0, 1, 2, 4, 20, 80]) {
              for (const line of component.render(width)) assert.ok(visibleWidth(line) <= width);
            }
            component.setExpanded(false);
            bindings.setUserBindings({ "app.tools.expand": ["ctrl+o", "ctrl+shift+o"] });
            component.invalidate();
            assert.match(render(), /ctrl\+o\/ctrl\+shift\+o to expand/u);
            assert.ok(actions.every((action) => action === "app.tools.expand"));
            assert.equal(JSON.stringify(message), before);
          }
        } finally {
          setKeybindings(previous);
        }
      },
    );
  });

  test("generated conversation rows render decoded outcomes through native Pi components", async ({ signal }) => {
    await ensureFixture();
    initTheme("dark", false);
    await loaders.run(
      () =>
        new DefaultResourceLoader({
          cwd: root,
          agentDir,
          settingsManager: SettingsManager.inMemory({}),
          additionalExtensionPaths: [join(output, "index.ts")],
        }),
      signal,
      (loader) => {
        const loaded = loader.getExtensions();
        assert.deepEqual(loaded.errors, []);
        const main = loaded.extensions[0];
        assert.ok(main);
        const payload = {
          jobId: "job_native",
          state: "partial",
          timedOut: false,
          result: "# Native findings\n\n- Decoded result",
          error: "Verification failed",
          limitations: ["No live provider"],
        };
        const definition = main.tools.get("subagent_wait")?.definition;
        assert.ok(definition?.renderResult);
        const renderResult = definition.renderResult;
        let resultRendered = false;
        const row = new ToolExecutionComponent(
          "subagent_wait",
          "native_wait",
          { jobId: payload.jobId },
          undefined,
          {
            ...definition,
            renderResult(...args) {
              resultRendered = true;
              return renderResult(...args);
            },
          },
          { requestRender() {} } as TUI,
          root,
        );
        row.updateResult({ content: [{ type: "text", text: '{"truncated' }], details: payload, isError: false });
        assert.ok(resultRendered);
        assert.match(stripVTControlCharacters(row.render(100).join("\n")), /job_native · partial/u);
        row.setExpanded(true);
        const expanded = stripVTControlCharacters(row.render(100).join("\n"));
        assert.match(expanded, /Native findings/u);
        assert.match(expanded, /Decoded result/u);
        assert.match(expanded, /Verification failed/u);
        assert.doesNotMatch(expanded, /truncated|\\n/u);
        const renderer = main.messageRenderers.get("pi-subagents-completion");
        assert.ok(renderer);
        const notification = new CustomMessageComponent(
          {
            role: "custom",
            customType: "pi-subagents-completion",
            content: '{"truncated',
            details: payload,
            display: true,
            timestamp: 0,
          },
          renderer,
        );
        assert.match(stripVTControlCharacters(notification.render(100).join("\n")), /job_native · partial/u);
        notification.setExpanded(true);
        const body = stripVTControlCharacters(notification.render(100).join("\n"));
        assert.match(body, /Native findings/u);
        assert.match(body, /Decoded result/u);
        assert.doesNotMatch(body, /truncated|\\n/u);
      },
    );
  });

  test("generated commands cross both lazy UI boundaries and preserve lifecycle cleanup", async ({ signal }) => {
    await ensureFixture();
    initTheme("dark");
    await loaders.run(
      () =>
        new DefaultResourceLoader({
          cwd: root,
          agentDir,
          settingsManager: SettingsManager.inMemory({}),
          additionalExtensionPaths: [join(output, "index.ts")],
        }),
      signal,
      async (loader) => {
        const main = loader.getExtensions().extensions[0];
        assert.ok(main);
        const tui = createTuiHarness({ width: 80 });
        const context = createMockContext({ mode: "tui", custom: tui.custom });
        const command = main.commands.get("subagents");
        assert.ok(command);
        try {
          for (const handler of main.handlers.get("session_start") ?? []) await handler({}, context.ctx);
          for (const route of ["", "settings"]) {
            signal.throwIfAborted();
            const running = command.handler(route, context.ctx);
            try {
              await tui.waitForOpen();
              assert.match(tui.render().join("\n"), route === "" ? /Jobs/u : /Preview · sample jobs/u);
            } finally {
              tui.press("ctrl+c");
              await running;
            }
          }
          assert.deepEqual(context.notifications, []);
          await assert.rejects(() => readFile(join(agentDir, "pi-subagents.json")), { code: "ENOENT" });
        } finally {
          for (const handler of main.handlers.get("session_shutdown") ?? []) await handler({}, context.ctx);
        }
      },
    );
  });

  test("child Jiti entrypoints stay inactive without broker credentials", async ({ signal }) => {
    await ensureFixture();
    await loaders.run(
      () =>
        new DefaultResourceLoader({
          cwd: root,
          agentDir,
          settingsManager: SettingsManager.inMemory({}),
          additionalExtensionPaths: [
            join(output, "child-communication-bridge.ts"),
            join(output, "child-readiness-probe.ts"),
          ],
        }),
      signal,
      (loader) => {
        const loaded = loader.getExtensions();
        assert.deepEqual(loaded.errors, []);
        assert.equal(loaded.extensions.length, 2);
        assert.deepEqual([...(loaded.extensions[0]?.tools.keys() ?? [])], []);
        assert.deepEqual([...(loaded.extensions[1]?.handlers.keys() ?? [])], []);
      },
    );
  });

  test("fresh credential-backed child loads the bridge and readiness entrypoints", async ({ signal }) => {
    await ensureFixture();
    signal.throwIfAborted();
    const childReady = loadCredentialBackedChild(output, agentDir, root, signal);
    children.push(childReady);
    const result = await childReady;
    signal.throwIfAborted();
    assert.deepEqual(result, {
      errors: 0,
      tools: ["subagent_send", "subagent_wait"],
      sendParameters: ["requestId", "message"],
      readinessHandlers: ["resources_discover", "session_shutdown"],
    });
  });

  test("cancellation releases a credential-backed child before reading its result", async ({ signal }) => {
    await ensureFixture();
    signal.throwIfAborted();
    const controller = new AbortController();
    const childReady = loadCredentialBackedChild(output, agentDir, root, AbortSignal.any([controller.signal, signal]));
    children.push(childReady);
    controller.abort();
    await assert.rejects(childReady, { name: "AbortError" });
  });
});

async function loadCredentialBackedChild(
  output: string,
  agentDir: string,
  cwd: string,
  signal: AbortSignal,
): Promise<{ errors: number; tools: string[]; sendParameters: string[]; readinessHandlers: string[] }> {
  const source = `
import fs from "node:fs";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
const [output, agentDir, cwd] = process.argv.slice(1);
const loader = new DefaultResourceLoader({
  cwd,
  agentDir,
  settingsManager: SettingsManager.inMemory({}),
  additionalExtensionPaths: [
    output + "/child-communication-bridge.ts",
    output + "/child-readiness-probe.ts",
  ],
});
await loader.reload();
const loaded = loader.getExtensions();
const send = loaded.extensions[0]?.tools.get("subagent_send");
process.stdout.write(JSON.stringify({
  errors: loaded.errors.length,
  tools: [...(loaded.extensions[0]?.tools.keys() ?? [])],
  sendParameters: Object.keys(send?.definition.parameters.properties ?? {}),
  readinessHandlers: [...(loaded.extensions[1]?.handlers.keys() ?? [])],
}));
fs.closeSync(4);
`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", source, output, agentDir, cwd], {
    cwd: resolve("."),
    signal,
    env: {
      ...process.env,
      PI_SUBAGENT_BROKER_FD: "3",
      PI_SUBAGENT_READINESS_FD: "4",
    },
    stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"],
  });
  let spawnError: Error | undefined;
  child.once("error", (error) => {
    spawnError = error;
  });
  const closed = new Promise<number | null>((resolveExit) => child.once("close", resolveExit));
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  try {
    const credentials = child.stdio[3];
    assert.ok(credentials && "end" in credentials);
    let credentialError: Error | undefined;
    credentials.once("error", (error) => {
      credentialError = error;
    });
    credentials.end(
      JSON.stringify({
        communication: { host: "127.0.0.1", port: 31_337, token: "a".repeat(64) },
        expectedTools: ["subagent_send", "subagent_wait"],
        selection: { provider: "test", model: "model", thinkingLevel: "off" },
      }),
    );
    const code = await closed;
    if (spawnError) throw spawnError;
    if (credentialError) throw credentialError;
    assert.equal(code, 0, stderr);
    assert.ok(stdout, "credential-backed child exited without a result");
    return JSON.parse(stdout) as {
      errors: number;
      tools: string[];
      sendParameters: string[];
      readinessHandlers: string[];
    };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
}

function requireOutput(metadata: BuildMetadata, path: string) {
  const output = metadata.outputs?.[path];
  assert.ok(output, `missing fixture output: ${path}`);
  return output;
}
