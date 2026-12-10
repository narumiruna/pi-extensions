import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionContext,
  type InlineExtension,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { fleetDebugFixture } from "./debug-fixture.js";

const name = "pi_fleet_debug";
const fauxSpecifier = "@earendil-works/pi-ai/providers/faux";

test.for([
  { route: "direct", mode: "tui", tools: undefined },
  { route: "codemode", mode: "rpc", tools: ["read", "codemode", name] },
  { route: "denied", mode: "rpc", tools: ["read", "codemode"] },
] as const)(
  "packaged Fleet debug tool via $route follows Pi tool policy across reload",
  async ({ route, mode, tools }, context) => {
    const { root, records, settings, settingsPath } = fleetDebugFixture(context);
    const previousDir = process.env.PI_CODING_AGENT_DIR;
    let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
    try {
      process.env.PI_CODING_AGENT_DIR = root;
      const { createFauxCore, fauxAssistantMessage, fauxToolCall } = (await import(
        fauxSpecifier
      )) as typeof import("@earendil-works/pi-ai/providers/faux");
      const faux = createFauxCore({ api: "fleet-test", provider: "fleet-test", models: [{ id: "fixture" }] });
      const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null });
      const registry = new ModelRegistry(modelRuntime);
      registry.registerProvider(faux.provider, {
        api: faux.api,
        apiKey: "test",
        baseUrl: "http://localhost",
        streamSimple: faux.streamSimple,
        models: faux.models,
      });
      const model = registry.find(faux.provider, "fixture");
      assert.ok(model);
      const settingsManager = SettingsManager.inMemory({
        codemode: { mode: route === "direct" ? "on" : "only" },
        compaction: { enabled: false },
        retry: { enabled: false },
      });
      const builtinSpecifier = new URL("extensions/index.js", import.meta.resolve("@earendil-works/pi-coding-agent"))
        .href;
      const { builtInExtensions } = (await import(builtinSpecifier)) as { builtInExtensions: InlineExtension[] };
      const loader = new DefaultResourceLoader({
        cwd: root,
        agentDir: root,
        settingsManager,
        extensionFactories: builtInExtensions,
        noExtensions: true,
        noSkills: true,
        noContextFiles: true,
        additionalExtensionPaths: ["builtin:codemode", resolve("packages/pi-fleet")],
      });
      await loader.reload();
      assert.deepEqual(loader.getExtensions().errors, []);
      ({ session } = await createAgentSession({
        cwd: root,
        agentDir: root,
        modelRuntime,
        model,
        settingsManager,
        resourceLoader: loader,
        sessionManager: SessionManager.inMemory(root),
        ...(tools ? { tools: [...tools] } : {}),
      }));
      const errors: unknown[] = [];
      const { ctx } = createMockContext({
        mode,
        hasUI: true,
        confirm: async () => assert.fail("diagnostic must not prompt"),
      });
      await session.bindExtensions({
        mode,
        uiContext: (ctx as ExtensionContext).ui,
        onError: (error) => errors.push(error),
      });
      const initial = session.getActiveToolNames();
      assert.ok(!session.getCallableToolNames().includes(name));
      assert.deepEqual(records(), []);
      await settings.update({ debug: true, defaultTerminal: "ghostty" });
      assert.ok(!session.getCallableToolNames().includes(name));
      await session.reload();
      assert.equal(session.getCallableToolNames().includes(name), route !== "denied");
      assert.ok(
        session
          .getActiveToolNames()
          .filter((tool) => tool !== name)
          .every((tool) => initial.includes(tool)),
      );
      const before = records();
      const call =
        route === "direct"
          ? fauxToolCall(name, {})
          : fauxToolCall("codemode", {
              code: 'const result = await tools.pi_fleet_debug({}); text(result.terminal.source + ":" + result.terminal.backend);',
            });
      faux.setResponses([fauxAssistantMessage(call), fauxAssistantMessage("done")]);
      await session.prompt("Inspect the local Fleet state");
      const toolResult = session.agent.state.messages.findLast((message) => message.role === "toolResult");
      assert.ok(toolResult && toolResult.role === "toolResult");
      assert.equal(toolResult.isError, route === "denied", JSON.stringify(toolResult.content));
      if (route === "direct") assert.match(JSON.stringify(toolResult.content), /Local Pi Fleet group: not joined/u);
      if (route === "codemode") assert.match(JSON.stringify(toolResult.content), /configured:ghostty/u);
      assert.deepEqual(records(), before);
      if (process.getuid !== undefined)
        assert.deepEqual(
          before.map(({ event }) => event),
          ["startup"],
        );

      await settings.update({ debug: false });
      assert.equal(session.getCallableToolNames().includes(name), route !== "denied");
      await session.reload();
      assert.deepEqual(session.getActiveToolNames(), initial);
      assert.ok(!session.getCallableToolNames().includes(name));
      const after = records();
      writeFileSync(settingsPath, '{"debug":"invalid"}');
      await session.reload();
      assert.ok(!session.getCallableToolNames().includes(name));
      assert.deepEqual(records(), after);
      assert.deepEqual(errors, []);
    } finally {
      await session?.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      session?.dispose();
      if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousDir;
    }
  },
);
