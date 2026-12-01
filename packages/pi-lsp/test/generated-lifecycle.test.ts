import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  DefaultResourceLoader,
  ExtensionRunner,
  type ModelRegistry,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { fixture } from "./lifecycle-support.js";

for (const [entry, kind, hang] of [
  ["packages/pi-lsp", "diagnostics", false],
  ["packages/pi-lsp", "fix", false],
  ["packages/pi-lsp/src/index.ts", "diagnostics", false],
  ["packages/pi-lsp/src/index.ts", "fix", false],
  ["packages/pi-lsp", "diagnostics", true],
  ["packages/pi-lsp", "fix", true],
] as const) {
  test(`${entry}: ${kind} ${hang ? "drains active work before invalidation" : "completes on first use"}`, async () => {
    const firstMethod = kind === "fix" ? "textDocument/codeAction" : "initialize";
    const f = fixture(hang ? `lifecycle-hang-${firstMethod}` : undefined);
    const agentDir = path.join(f.root, "agent");
    mkdirSync(agentDir);
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
    writeFileSync(
      path.join(agentDir, "pi-lsp.json"),
      JSON.stringify({
        timeout: 1_000,
        servers: {
          fixture: {
            command: [f.adapter.defaultCommand.command, ...f.adapter.defaultCommand.args],
            extensions: [".go"],
            env: f.adapter.env,
          },
        },
      }),
    );
    let runner: ExtensionRunner | undefined;
    let invalidated = false;
    try {
      const loader = new DefaultResourceLoader({
        cwd: f.root,
        agentDir,
        settingsManager: SettingsManager.inMemory({}),
        additionalExtensionPaths: [path.resolve(entry)],
      });
      await loader.reload();
      const loaded = loader.getExtensions();
      assert.deepEqual(loaded.errors, []);
      runner = new ExtensionRunner(
        loaded.extensions,
        loaded.runtime,
        f.root,
        SessionManager.inMemory(f.root),
        {} as ModelRegistry,
      );
      const errors: unknown[] = [];
      runner.onError((error) => {
        errors.push(error);
      });
      const tools = () =>
        runner?.getAllRegisteredTools().map(({ definition }) => ({
          name: definition.name,
          description: definition.description,
          parameters: definition.parameters,
          constrainedSampling: definition.constrainedSampling,
          promptSnippet: definition.promptSnippet,
          promptGuidelines: definition.promptGuidelines,
        }));
      const before = JSON.stringify(tools());
      assert.deepEqual(
        tools()?.map(({ name }) => name),
        ["lsp_diagnostics", "lsp_fix"],
      );
      await runner.emit({ type: "session_start", reason: "startup" });
      assert.deepEqual(f.events(), [], "startup must not spawn a server");
      const ctx = runner.createToolContext("test", f.controller.signal);
      const tool = runner.getToolDefinition(`lsp_${kind}`);
      assert.ok(tool);
      const task = f.track(
        tool.execute(
          "test",
          { root: f.root, path: "main.go", paths: ["main.go"], write: true },
          f.controller.signal,
          undefined,
          ctx,
        ),
      );
      if (hang) {
        await f.ready(firstMethod);
      } else {
        const result = await task;
        assert.match(
          result.content.find((content) => content.type === "text")?.text ?? "",
          kind === "fix" ? /updated main\.go/ : /0 diagnostic\(s\) across 1 file/,
        );
        assert.equal(readFileSync(f.file, "utf8"), kind === "fix" ? "// fixed\npackage main\n" : "package main\n");
        assert.deepEqual(
          f
            .events()
            .slice(-4)
            .map(({ method }) => method),
          ["textDocument/didClose", "shutdown", "exit", "exited"],
        );
        f.exited();
      }
      assert.equal(JSON.stringify(tools()), before);
      await runner.emit({ type: "session_shutdown", reason: "reload" });
      f.exited();
      runner.invalidate();
      invalidated = true;
      assert.throws(() => ctx.ui, /stale/);
      if (hang) await assert.rejects(task, /aborted|cancelled/);
      assert.deepEqual(errors, []);
    } finally {
      f.controller.abort();
      if (runner && !invalidated) await runner.emit({ type: "session_shutdown", reason: "quit" });
      await f.dispose();
      vi.unstubAllEnvs();
    }
  });
}
