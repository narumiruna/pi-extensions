import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { withGeneratedRuntime } from "../../../test/generated-runtime-fixture.js";
import { registerRuntimeBuilderContract } from "../../../test/runtime-builder-contract.js";
import { createMockContext } from "../../../test/support.js";
import { FLEET_TERMINALS } from "../src/terminals/registry.js";

const { packageRoot, loadBuilder } = registerRuntimeBuilderContract({
  packageId: "pi-fleet",
  forbiddenEagerInputs: [
    ...FLEET_TERMINALS.map((id) => `src/terminals/${id}.ts`),
    "src/terminals/factory.ts",
    "src/children/launcher.ts",
    "src/children/pi-invocation.ts",
    "src/pi/menu.ts",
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

for (const terminal of ["tmux", "rex", "zmx"] as const) {
  test.skipIf(process.platform === "win32")(
    `generated first spawn reaches fake ${terminal} preflight through Jiti`,
    async () => {
      const fixture = await mkdtemp(join(tmpdir(), `fleet-${terminal}-`));
      try {
        if (terminal === "tmux") {
          await writeFile(join(fixture, "tmux"), "#!/bin/sh\n[ \"$1\" = -V ] || exit 1\nprintf 'tmux 3.4\\n'\n", {
            mode: 0o700,
          });
          vi.stubEnv("PATH", `${fixture}${delimiter}${process.env.PATH ?? ""}`);
          vi.stubEnv("TMUX", "fixture");
          vi.stubEnv("TMUX_PANE", "%7");
        } else if (terminal === "zmx") {
          await writeFile(join(fixture, "zmx"), "#!/bin/sh\n[ \"$1\" = version ] || exit 1\nprintf 'zmx 1.0.2\\n'\n", {
            mode: 0o700,
          });
          vi.stubEnv("PATH", `${fixture}${delimiter}${process.env.PATH ?? ""}`);
          vi.stubEnv("ZMX_SESSION_PREFIX", undefined);
          vi.stubEnv("ZMX_DIR", fixture);
        } else {
          const block = "block:01a26092-9619-7429-b992-b147bf7623a5";
          const version = { rex_version: "1.0.1" };
          const identity = {
            ...version,
            block_id: block,
            session_id: "session:01a26092-9619-71a7-b75e-39b418013f8a",
            endpoint: "unix:///fixture/rex.sock",
            principal: { transport: "unix", uid: process.getuid?.() },
          };
          await writeFile(
            join(fixture, "rex"),
            [
              "#!/bin/sh",
              'case "$3" in',
              `version) printf '%s\\n' '${JSON.stringify(version)}' ;;`,
              `whoami) printf '%s\\n' '${JSON.stringify(identity)}' ;;`,
              "*) exit 1 ;;",
              "esac",
              "",
            ].join("\n"),
            { mode: 0o700 },
          );
          vi.stubEnv("REX_BLOCK", block);
          vi.stubEnv("REX_BIN_DIR", fixture);
          vi.stubEnv("REX_SERVER", undefined);
        }
        await withGeneratedRuntime(packageRoot, await loadBuilder(), async (extension) => {
          const spawn = extension.tools.get("fleet_new")?.definition;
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
              spawn.execute("first-spawn", { terminal }, undefined, undefined, ctx as unknown as ExtensionToolContext),
              {
                name: "AbortError",
                message:
                  terminal === "zmx"
                    ? "Pi Fleet launch cancelled before creating a detached zmx session"
                    : "Pi Fleet launch cancelled before creating a split",
              },
            );
            assert.equal(confirmations.length, 1);
            assert.match(
              confirmations[0] ?? "",
              terminal === "zmx" ? /Detached zmx session/u : new RegExp(`${terminal} split: right`, "iu"),
            );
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
}
