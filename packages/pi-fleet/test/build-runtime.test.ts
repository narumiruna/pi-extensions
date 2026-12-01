import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { withGeneratedRuntime } from "../../../test/generated-runtime-fixture.js";
import { registerRuntimeBuilderContract } from "../../../test/runtime-builder-contract.js";
import { createMockContext } from "../../../test/support.js";

const { packageRoot, loadBuilder } = registerRuntimeBuilderContract({
  packageId: "pi-fleet",
  forbiddenEagerInputs: [
    "src/ghostty.ts",
    "src/launch-runtime.ts",
    "src/launcher.ts",
    "src/menu.ts",
    "src/pi-invocation.ts",
    "src/tmux.ts",
    "src/zellij.ts",
  ],
  forbiddenEagerExternals: ["@narumitw/pi-tui-kit"],
});

test("generated runtime is loadable by Pi's Jiti resource loader", async () => {
  await withGeneratedRuntime(packageRoot, await loadBuilder(), (extension) => {
    assert.ok(extension?.commands.has("fleet"));
    assert.ok(extension?.handlers.has("session_start"));
    assert.ok(extension?.handlers.has("session_shutdown"));
  });
});

test.skipIf(process.platform === "win32")(
  "generated first spawn reaches fake tmux preflight through Jiti",
  async () => {
    const fixture = await mkdtemp(join(tmpdir(), "fleet-tmux-"));
    try {
      await writeFile(join(fixture, "tmux"), "#!/bin/sh\n[ \"$1\" = -V ] || exit 1\nprintf 'tmux 3.4\\n'\n", {
        mode: 0o700,
      });
      vi.stubEnv("PATH", `${fixture}${delimiter}${process.env.PATH ?? ""}`);
      vi.stubEnv("TMUX", "fixture");
      vi.stubEnv("TMUX_PANE", "%7");
      await withGeneratedRuntime(packageRoot, await loadBuilder(), async (extension) => {
        const spawn = extension.tools.get("session_spawn")?.definition;
        assert.ok(spawn);
        const confirmations: string[] = [];
        const { ctx } = createMockContext({
          mode: "rpc",
          cwd: fixture,
          confirm: async (_title: string, message: string) => {
            confirmations.push(message);
            return false;
          },
        });
        try {
          for (const handler of extension.handlers.get("session_start") ?? []) {
            await handler({ reason: "startup" }, ctx);
          }
          await assert.rejects(
            spawn.execute(
              "first-spawn",
              { terminal: "tmux" },
              undefined,
              undefined,
              ctx as unknown as ExtensionToolContext,
            ),
            {
              name: "AbortError",
              message: "Pi Fleet launch cancelled before creating a split",
            },
          );
          assert.equal(confirmations.length, 1);
          assert.match(confirmations[0] ?? "", /tmux split: right/u);
        } finally {
          for (const handler of extension.handlers.get("session_shutdown") ?? []) {
            await handler({ reason: "quit" }, ctx);
          }
        }
      });
    } finally {
      vi.unstubAllEnvs();
      await rm(fixture, { recursive: true, force: true });
    }
  },
);
