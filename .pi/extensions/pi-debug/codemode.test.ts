import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  getCurrentTools,
  InMemoryCredentialStore,
  InMemoryModelsStore,
} from "@earendil-works/pi-ai";
import {
  type AgentSession,
  createAgentSession,
  createCodemodeExtension,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";

function example(readme: string, heading: string) {
  const section = readme.split(`## ${heading}\n`)[1]?.split("\n## ")[0];
  const code = section?.match(/```js\n([\s\S]+?)\n```/)?.[1];
  assert.ok(code, `Missing README example: ${heading}`);
  return code;
}

async function checkRegistration(session: AgentSession) {
  const runner = session.extensionRunner;
  const tools = runner.getAllRegisteredTools().map(({ definition }) => definition.name);
  assert.deepEqual(
    tools.filter((name) => name === "pi_debug" || name === "runtime_diagnostics"),
    ["pi_debug"],
  );
  assert.equal(runner.getRegisteredCommands().filter(({ name }) => name === "runtime-diagnostics").length, 1);
  const captures = () =>
    session.sessionManager
      .getBranch()
      .filter((entry) => entry.type === "custom" && entry.customType === "pi-debug:provider-request");
  const before = captures().length;
  await runner.emitBeforeProviderRequest({ input: "private-test-prompt" });
  assert.equal(captures().length, before + 1);
  assert.doesNotMatch(JSON.stringify(captures()), /private-test-prompt/);
}

const exerciseBoth = `
  const signature = await api("pi_debug")
  for (const field of ["pendingReplies:", "cursor:", "summary:", "outputNote?:"]) {
    if (!signature.includes(field)) throw new Error(signature)
  }
  if (await describeTool("runtime_diagnostics")) throw new Error("Old tool still registered")
  async function rejects(args, message) {
    try { await tools.pi_debug(args) }
    catch (error) { if (String(error).includes(message)) return; throw error }
    throw new Error("Missing rejection: " + message)
  }
  async function status() {
    const result = await tools.pi_debug({})
    if (result.format !== "runtime-diagnostics/v2" || result.action !== "status") throw new Error("Missing status")
    return result.summary.current.model
  }
  const model = await status()
  await tools.pi_debug({ action: "start" })
  try {
    if (await status() !== model) throw new Error("TUI changed diagnostic target")
    await rejects({ action: "stop", sections: ["tools"] }, "Invalid pi_debug")
    const screen = await tools.pi_debug({ action: "screen" })
    if (screen.kind !== "screen") throw new Error("Lost TUI")
    await rejects({ action: "reply", text: "unexpected" }, "No mock request")
  } finally {
    await tools.pi_debug({ action: "stop" })
  }
  if (await status() !== model) throw new Error("Lost diagnostics")
  const bundle = await tools.pi_debug({ action: "bundle" })
  if (!bundle.export.sanitized || JSON.stringify(bundle).includes(${JSON.stringify(process.cwd())})) throw new Error("Unsafe bundle")
  const configured = await tools.pi_debug({ action: "configure", maxRecords: 2 })
  if (configured.summary.capture.policy.maxRecords !== 2) throw new Error("Control failed")
  await rejects({ action: "configure" }, "requires maxRecords or maxAgeMinutes")
  return "verified"
`;

for (const mode of ["on", "only"] as const) {
  test(`runs both README examples through native codemode (${mode}) after reload`, async () => {
    const readme = await readFile(join(import.meta.dirname, "README.md"), "utf8");
    const runtime = example(readme, "Runtime diagnostics");
    const tui = example(readme, "Isolated TUI");
    const root = await mkdtemp(join(tmpdir(), "pi-debug-codemode-"));
    let session: AgentSession | undefined;
    try {
      vi.stubEnv("HOME", root);
      vi.stubEnv("PI_CODING_AGENT_DIR", root);
      vi.stubEnv("PI_OFFLINE", "1");
      const faux = fauxProvider({ tokensPerSecond: Infinity });
      const modelRuntime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsStore: new InMemoryModelsStore(),
        modelsPath: null,
        refreshOnCreate: false,
        allowModelNetwork: false,
      });
      modelRuntime.registerNativeProvider(faux.provider);
      const settingsManager = SettingsManager.inMemory({ defaultTools: ["+codemode"], retry: { enabled: false } });
      if (mode === "only") {
        const extensions = join(root, ".pi", "extensions");
        await mkdir(extensions, { recursive: true });
        await symlink(import.meta.dirname, join(extensions, "pi-debug"), "dir");
        settingsManager.setProjectTrusted(true);
      }
      const loader = new DefaultResourceLoader({
        cwd: root,
        agentDir: root,
        settingsManager,
        noExtensions: mode === "on",
        noSkills: true,
        noContextFiles: true,
        additionalExtensionPaths: [
          ...(mode === "on" ? [join(import.meta.dirname, "index.ts")] : []),
          "builtin:codemode",
        ],
        extensionFactories: [
          { name: "codemode", builtin: true, factory: createCodemodeExtension({ mode, models: false }) },
        ],
      });
      await loader.reload();
      assert.deepEqual(loader.getExtensions().errors, []);
      ({ session } = await createAgentSession({
        cwd: root,
        agentDir: root,
        modelRuntime,
        model: faux.getModel(),
        excludeTools: ["read", "bash", "edit", "write"],
        settingsManager,
        resourceLoader: loader,
        sessionManager: SessionManager.inMemory(root),
      }));
      const errors: unknown[] = [];
      await session.bindExtensions({ mode: "print", onError: (error) => errors.push(error) });
      await checkRegistration(session);
      await session.reload();
      await checkRegistration(session);
      let declared: string[] = [];
      faux.setResponses([
        ({ messages }) => {
          declared = getCurrentTools(messages).map((tool) => tool.name);
          return fauxAssistantMessage(fauxToolCall("codemode", { code: runtime }));
        },
        fauxAssistantMessage(fauxToolCall("codemode", { code: tui })),
        fauxAssistantMessage(fauxToolCall("codemode", { code: exerciseBoth })),
        fauxAssistantMessage("done"),
      ]);
      await session.prompt("Test pi_debug through codemode");
      assert.deepEqual(errors, []);
      assert.ok(declared.includes("codemode"));
      assert.ok(!declared.includes("pi_debug"));
      assert.ok(!declared.includes("runtime_diagnostics"));
      const results = session.messages.filter((message) => message.role === "toolResult");
      assert.equal(results.length, 3);
      for (const result of results) {
        assert.equal(result.toolName, "codemode");
        assert.equal(result.isError, false, JSON.stringify(result.content));
      }
      assert.deepEqual(results[0].content.slice(1), [
        { type: "text", text: JSON.stringify({ action: "status", capture: true, privacyPassed: true }) },
      ]);
      assert.deepEqual(results[1].content.slice(1), [
        { type: "text", text: JSON.stringify({ cols: 42, rows: 12, hasNotes: true }) },
      ]);
      assert.match(JSON.stringify(results[2].content), /verified/);
    } finally {
      session?.dispose();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  }, 15_000);
}
