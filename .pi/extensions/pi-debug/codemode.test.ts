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
  const tool = await tools.pi_debug({ toolName: "pi_debug" })
  const visibility = tool.details.tools.visibility.items[0]
  if (visibility.exposure !== "codemode" || !visibility.registered || !visibility.callable) {
    throw new Error("Unexpected visibility: " + JSON.stringify(visibility))
  }
  const requests = (await tools.pi_debug({ action: "show", limit: 2 })).details.providerRequestCapture.recent
  const selection = { kind: "provider", from: requests[0].id, to: requests[1].id }
  const change = (await tools.pi_debug({ action: "compare", pair: selection })).details.providerRequestCapture.comparison
  if (!selection.to || change.toId !== selection.to) throw new Error("Wrong provider entry")
  const before = await tools.pi_debug({ action: "checkpoint" })
  await tools.pi_debug({ action: "start" })
  try {
    if (await status() !== model) throw new Error("TUI changed diagnostic target")
    await rejects({ action: "stop", sections: ["tools"] }, "Invalid pi_debug")
    const screen = await tools.pi_debug({ action: "screen" })
    if (screen.kind !== "screen") throw new Error("Lost TUI")
    await rejects({ action: "reply", text: "unexpected" }, "No mock request")
    const child = await tools.pi_debug({ action: "inspect" })
    if (child.target !== "sandbox" || child.tools.includes("pi_debug")) throw new Error("Mixed diagnostic targets")
    const after = await tools.pi_debug({ action: "checkpoint" })
    const pair = { kind: "runtime", from: before.summary.checkpointId, to: after.summary.checkpointId }
    const result = await tools.pi_debug({ action: "compare", pair })
    if (result.details.timeline.comparison.modelChanged !== false) throw new Error("Wrong comparison target")
  } finally {
    await tools.pi_debug({ action: "stop" })
  }
  if (await status() !== model) throw new Error("Lost diagnostics")
  await tools.pi_debug({ action: "start", record: true })
  try {
    await tools.pi_debug({ action: "baseline" })
    await tools.pi_debug({ action: "send", text: "replay check", waitFor: { contains: "replay check", stableMs: 50 } })
    const diff = await tools.pi_debug({ action: "diff" })
    const style = await tools.pi_debug({ action: "styles" })
    if (!diff.changes.length || !style.runs.length) throw new Error("Missing screen observations")
    const replay = await tools.pi_debug({ action: "replay", sizes: [{ cols: 70, rows: 16 }] })
    if (replay.runs[0].status !== "passed") throw new Error(JSON.stringify(replay))
  } finally {
    await tools.pi_debug({ action: "stop" })
  }
  const bundle = await tools.pi_debug({ action: "bundle" })
  if (!bundle.export.sanitized || JSON.stringify(bundle).includes(${JSON.stringify(process.cwd())})) throw new Error("Unsafe bundle")
  const info = await tools.pi_debug({ sections: ["context", "performance"] })
  if (!info.details.context.systemPrompt.bytes || !info.details.performance) throw new Error("Missing measurements")
  const configured = await tools.pi_debug({ action: "configure", maxRecords: 2 })
  if (configured.summary.capture.policy.maxRecords !== 2) throw new Error("Control failed")
  await rejects({ action: "configure" }, "requires maxRecords or maxAgeMinutes")
  return "verified"
`;

for (const mode of ["on", "only"] as const) {
  test(`runs all README examples through native codemode (${mode}) after reload`, async () => {
    const readme = await readFile(join(import.meta.dirname, "README.md"), "utf8");
    const runtime = example(readme, "Runtime diagnostics");
    const tui = example(readme, "Isolated TUI");
    const compare = example(readme, "Compare two records");
    const replay = example(readme, "Replay a regression test");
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
        fauxAssistantMessage(fauxToolCall("codemode", { code: compare })),
        fauxAssistantMessage(fauxToolCall("codemode", { code: replay })),
        fauxAssistantMessage("done"),
      ]);
      await session.prompt("Test pi_debug through codemode");
      assert.deepEqual(errors, []);
      assert.ok(declared.includes("codemode"));
      assert.ok(!declared.includes("pi_debug"));
      assert.ok(!declared.includes("runtime_diagnostics"));
      const results = session.messages.filter((message) => message.role === "toolResult");
      assert.equal(results.length, 5);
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
      assert.match(JSON.stringify(results[3].content), /fromId.*toId/);
      assert.deepEqual(results[4].content.slice(1), [
        {
          type: "text",
          text: JSON.stringify([
            { cols: 80, rows: 24, status: "passed", checks: 1 },
            { cols: 42, rows: 12, status: "passed", checks: 1 },
          ]),
        },
      ]);
    } finally {
      session?.dispose();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  }, 45_000);
}
