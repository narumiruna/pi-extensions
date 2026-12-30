import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
  createAgentSession,
  createCodemodeExtension,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";

for (const mode of ["on", "only"] as const) {
  test(`runs the README example through native codemode (${mode}) without declaring pi_debug`, async () => {
    const readme = await readFile(join(import.meta.dirname, "README.md"), "utf8");
    const example = readme.match(/```js\n([\s\S]+?)\n```/)?.[1];
    assert.ok(example);
    const root = await mkdtemp(join(tmpdir(), "pi-debug-codemode-"));
    let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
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
      const loader = new DefaultResourceLoader({
        cwd: root,
        agentDir: root,
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noContextFiles: true,
        additionalExtensionPaths: [join(import.meta.dirname, "index.ts")],
        extensionFactories: [createCodemodeExtension({ mode, models: false })],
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
      await session.bindExtensions({ mode: "print" });
      let declared: string[] = [];
      faux.setResponses([
        ({ messages }) => {
          declared = getCurrentTools(messages).map((tool) => tool.name);
          return fauxAssistantMessage(fauxToolCall("codemode", { code: example }));
        },
        fauxAssistantMessage(
          fauxToolCall("codemode", {
            code: `
            const signature = await api("pi_debug")
            if (!signature.includes("pendingReplies:") || !signature.includes("cursor:")) throw new Error(signature)
            await tools.pi_debug({ action: "start" })
            try {
              await tools.pi_debug({ action: "reply", text: "unexpected" })
              throw new Error("Missing rejection")
            } catch (error) {
              if (!String(error).includes("No mock request")) throw error
            } finally {
              await tools.pi_debug({ action: "stop" })
            }
            return "restarted and rejected"
          `,
          }),
        ),
        fauxAssistantMessage("done"),
      ]);
      await session.prompt("Test pi_debug through codemode");
      assert.ok(declared.includes("codemode"));
      assert.ok(!declared.includes("pi_debug"));
      const results = session.messages.filter((message) => message.role === "toolResult");
      assert.equal(results.length, 2);
      for (const result of results) {
        assert.equal(result.toolName, "codemode");
        assert.equal(result.isError, false, JSON.stringify(result.content));
      }
      assert.deepEqual(results[0].content.slice(1), [
        { type: "text", text: JSON.stringify({ cols: 42, rows: 12, hasNotes: true }) },
      ]);
      assert.match(JSON.stringify(results[1].content), /restarted and rejected/);
    } finally {
      session?.dispose();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  }, 15_000);
}
