import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { deferred, fixture } from "./lifecycle-support.js";

for (const outcome of ["caller cancellation", "session replacement", "import rejection"] as const) {
  test(`first client import: ${outcome} has no stale startup`, async () => {
    const f = fixture();
    const agentDir = path.join(f.root, "agent");
    mkdirSync(agentDir);
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
    vi.resetModules();
    const loading = deferred();
    const release = deferred();
    let constructed = 0;
    const importError = new Error("fixture client import failed");
    const rejectEarlyLoad = loading.promise.then(() => assert.fail("the client must not load before route selection"));
    void rejectEarlyLoad.catch(() => {});
    vi.doMock("../src/lsp-client.js", async (importOriginal) => {
      loading.resolve();
      await release.promise;
      if (outcome === "import rejection") throw importError;
      const { LspClient } = await importOriginal<typeof import("../src/lsp-client.js")>();
      return {
        LspClient: class extends LspClient {
          constructor(...args: ConstructorParameters<typeof LspClient>) {
            super(...args);
            constructed++;
          }
        },
      };
    });
    try {
      const { default: lsp } = await Promise.race([import("../src/index.js"), rejectEarlyLoad]);
      const mock = createMockPi();
      lsp(mock.pi);
      const { ctx, notifications, statuses } = createMockContext({
        cwd: f.root,
        mode: "rpc",
        isProjectTrusted: () => false,
      });
      async function emit(event: "session_start" | "session_shutdown", reason: string) {
        for (const handler of mock.events.get(event) ?? []) await handler({ type: event, reason }, ctx);
      }
      const configPath = path.join(agentDir, "pi-lsp.json");
      writeFileSync(configPath, "{");
      await Promise.race([emit("session_start", "startup"), rejectEarlyLoad]);
      assert.match(notifications[0]?.message ?? "", /^LSP config ignored:/u);
      assert.equal(notifications[0]?.level, "warning");
      writeFileSync(
        configPath,
        JSON.stringify({
          servers: {
            fixture: {
              command: [f.adapter.defaultCommand.command, ...f.adapter.defaultCommand.args],
              extensions: [".go"],
              env: f.adapter.env,
            },
          },
        }),
      );
      mkdirSync(path.join(f.root, ".pi"));
      writeFileSync(path.join(f.root, ".pi", "pi-lsp.json"), "{");
      const command = mock.commands.get("lsp");
      assert.ok(command);
      await Promise.race([command.handler("", ctx), rejectEarlyLoad]);
      assert.match(notifications.at(-1)?.message ?? "", /fixture LSP command:/u);
      const tool = mock.tools.find(({ name }) => name === "lsp_diagnostics");
      assert.ok(tool);
      const run = tool.execute as (...args: unknown[]) => Promise<unknown>;
      const execute = (signal: AbortSignal | undefined, server?: string) =>
        f.track(run("test", { paths: ["main.go"], server }, signal, undefined, ctx));
      await assert.rejects(
        Promise.race([execute(undefined, "missing"), rejectEarlyLoad]),
        /Configured LSP servers: fixture/u,
      );
      const task = execute(f.controller.signal);
      await Promise.race([loading.promise, task.then(() => assert.fail("tool finished without loading the client"))]);
      assert.equal(statuses.get("lsp"), undefined);
      assert.deepEqual(f.events(), []);
      let replacement: Promise<void> | undefined;
      const sibling = outcome === "caller cancellation" ? execute(undefined) : undefined;
      if (outcome === "caller cancellation") f.controller.abort();
      if (outcome === "session replacement") replacement = emit("session_start", "reload");
      release.resolve();
      if (outcome === "import rejection") {
        await assert.rejects(task, (error: unknown) => error instanceof Error && error.cause === importError);
      } else {
        await assert.rejects(task, /aborted/u);
      }
      await replacement;
      await sibling;
      assert.equal(getEventListeners(f.controller.signal, "abort").length, 0);
      assert.equal(constructed, sibling ? 1 : 0);
      assert.equal(f.events().filter(({ method }) => method === "ready").length, sibling ? 1 : 0);
      f.exited();
      await emit("session_shutdown", "quit");
    } finally {
      release.resolve();
      await f.dispose();
      vi.doUnmock("../src/lsp-client.js");
      vi.unstubAllEnvs();
    }
  });
}
