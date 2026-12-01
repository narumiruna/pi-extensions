import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { type BuildMetadata, registerRuntimeBuilderContract } from "../../../test/runtime-builder-contract.js";
import { createMockContext } from "../../../test/support.js";

const lazySources = ["src/command.ts", "src/git.ts", "src/session.ts", "src/status.ts"];

const { packageRoot, loadBuilder } = registerRuntimeBuilderContract({
  packageId: "pi-worktree",
  forbiddenEagerInputs: lazySources,
  forbiddenEagerExternals: ["@narumitw/pi-tui-kit"],
});

function assertSourceStartupBoundary(metadata: BuildMetadata): void {
  const eager = new Set<string>();
  const visit = (file: string) => {
    if (eager.has(file)) return;
    eager.add(file);
    for (const edge of metadata.inputs?.[file]?.imports ?? []) {
      if (!edge.external && edge.kind !== "dynamic-import") visit(edge.path);
    }
  };
  visit("src/index.ts");
  assert.ok(eager.has("src/settings.ts"), "settings must remain available at session binding");
  for (const source of lazySources) {
    assert.ok(metadata.inputs?.[source], `${source} must be present in the lazy graph`);
    assert.equal(eager.has(source), false, `${source} must not load at startup`);
  }
}

test("Pi's Jiti resource loader runs the first RPC menu from source and the generated runtime", async () => {
  const builder = await loadBuilder();
  const root = await mkdtemp(join(packageRoot, ".pi-worktree-build-test-"));
  const agentDir = join(root, "agent");
  const output = join(root, "dist");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  try {
    const metadata = await builder.buildRuntime({ outputDirectory: output });
    assertSourceStartupBoundary(metadata);
    assert.ok(builder.validateEagerGraph(metadata).eagerInputs.has("/src/settings.ts"));
    await mkdir(agentDir, { recursive: true });
    process.env.PI_CODING_AGENT_DIR = agentDir;
    const worktreeRoot = join(root, "worktrees");
    await writeFile(join(agentDir, "pi-worktree.json"), JSON.stringify({ worktreeRoot }));
    execFileSync("git", ["init", "-q"], { cwd: root });

    for (const directory of [join(packageRoot, "src"), output]) {
      const loader = new DefaultResourceLoader({
        cwd: root,
        agentDir,
        settingsManager: SettingsManager.inMemory({}),
        additionalExtensionPaths: [join(directory, "index.ts")],
      });
      await loader.reload();
      const loaded = loader.getExtensions();
      const dialogs: Array<{ title: string; choices: string[] }> = [];
      const context = createMockContext({
        cwd: root,
        mode: "rpc",
        select: async (title: string, choices: string[]) => {
          dialogs.push({ title, choices });
          return undefined;
        },
      });
      const extension = loaded.extensions[0];
      const shutdowns = extension?.handlers.get("session_shutdown") ?? [];
      try {
        assert.deepEqual(loaded.errors, []);
        assert.equal(loaded.extensions.length, 1);
        assert.equal(extension?.tools.size, 0);
        const command = extension?.commands.get("worktree");
        const start = extension?.handlers.get("session_start")?.[0];
        assert.ok(command && start && shutdowns.length === 1);
        await start({ type: "session_start", reason: "startup" }, context.ctx);
        await command.handler("", context.ctx);
        assert.deepEqual(context.notifications, [], directory);
        assert.equal(dialogs.length, 1, directory);
        assert.match(dialogs[0]?.title ?? "", /Registered: 1/u);
        assert.ok(dialogs[0]?.title.includes(`Worktree root: ${worktreeRoot} (user)`));
        assert.ok(dialogs[0]?.choices.includes("Worktree status"));
      } finally {
        for (const shutdown of shutdowns) await shutdown({ type: "session_shutdown", reason: "quit" }, context.ctx);
        loaded.runtime.invalidate("Worktree smoke complete");
      }
    }
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    await rm(root, { force: true, recursive: true });
  }
});
