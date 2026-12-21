import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { createPiLauncher } from "../src/children/launcher.js";
import { PiInvocationError, resolvePiInvocation } from "../src/children/pi-invocation.js";

async function fixture(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp("/tmp/pi-fleet-invocation-test-");
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function createCorePackage(root: string, version = "1.8.0"): Promise<string> {
  const packageDirectory = join(root, "core package");
  await mkdir(join(packageDirectory, "dist"), { recursive: true });
  await writeFile(
    join(packageDirectory, "package.json"),
    JSON.stringify({ name: "@earendil-works/pi-coding-agent", version, bin: { pi: "dist/cli.js" } }),
  );
  await writeFile(join(packageDirectory, "dist/cli.js"), "console.log('pi');\n");
  return packageDirectory;
}

test("Pi invocation resolves Node and Bun package entrypoints without PATH lookup", async () => {
  await fixture(async (root) => {
    const packageDirectory = await createCorePackage(root);
    const realPackageDirectory = await realpath(packageDirectory);
    assert.deepEqual(
      resolvePiInvocation(["--name", "child"], {
        execPath: "/runtime path/node",
        packageDir: packageDirectory,
        runtimeKind: "node",
      }),
      {
        command: "/runtime path/node",
        args: [join(realPackageDirectory, "dist/cli.js"), "--name", "child"],
      },
    );
    assert.deepEqual(
      resolvePiInvocation([], {
        execPath: "/runtime path/bun",
        packageDir: packageDirectory,
        runtimeKind: "bun",
      }),
      { command: "/runtime path/bun", args: [join(realPackageDirectory, "dist/cli.js")] },
    );
  });
});

test("Pi invocation leaves an explicitly selected default profile unchanged", async () => {
  await fixture(async (root) => {
    const packageDir = await createCorePackage(root);
    const runtime = {
      execPath: process.execPath,
      packageDir,
      runtimeKind: "node" as const,
      agentDir: join(homedir(), CONFIG_DIR_NAME, "agent"),
    };
    const args = ["--name", "child"];
    assert.deepEqual(resolvePiInvocation(args, runtime), {
      command: process.execPath,
      args: [join(await realpath(packageDir), "dist/cli.js"), ...args],
    });
  });
});

test.each([
  { version: "1.7.0", hasAgentDirFlag: true },
  { version: "1.6.0", hasAgentDirFlag: false },
])("Pi $version selects the parent profile from a different child cwd", async ({ version, hasAgentDirFlag }) => {
  await fixture(async (root) => {
    const packageDir = await createCorePackage(root, version);
    const profile = join(root, "work's profile");
    const childCwd = join(root, "child cwd");
    await mkdir(childCwd);
    await writeFile(
      join(packageDir, "dist/cli.js"),
      `const args = process.argv.slice(2);
const selected = ${hasAgentDirFlag} && args[0] === "--agent-dir" ? args.splice(0, 2)[1] : process.env.PI_CODING_AGENT_DIR;
console.log(JSON.stringify({ args, selected, cwd: process.cwd() }));\n`,
    );
    const runtime = {
      execPath: process.execPath,
      packageDir,
      runtimeKind: "node" as const,
      agentDir: relative(process.cwd(), profile),
    };
    const args = ["--name", "child"];
    const invocation = resolvePiInvocation(args, runtime);
    assert.deepEqual(invocation.args.slice(1), hasAgentDirFlag ? ["--agent-dir", profile, ...args] : args);
    const launcher = await createPiLauncher(invocation, root);
    const stdout = execFileSync(launcher.command, {
      cwd: childCwd,
      env: { PI_CODING_AGENT_DIR: join(root, "stale profile") },
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(stdout), { args, selected: profile, cwd: await realpath(childCwd) });
    await launcher.cleanup();
  });
});

test("Pi invocation accepts a standalone executable only inside its package", async () => {
  await fixture(async (root) => {
    const packageDirectory = await createCorePackage(root);
    const standalone = join(packageDirectory, "pi");
    await writeFile(standalone, "#!/bin/sh\nexit 0\n");
    await chmod(standalone, 0o700);
    const realStandalone = await realpath(standalone);
    assert.deepEqual(
      resolvePiInvocation(["--name", "child"], {
        execPath: standalone,
        packageDir: packageDirectory,
        runtimeKind: "bun",
      }),
      { command: realStandalone, args: ["--name", "child"] },
    );
  });
});

test("Pi invocation fails closed for missing, escaping, or unsupported runtimes", async () => {
  await fixture(async (root) => {
    const packageDirectory = await createCorePackage(root);
    await writeFile(
      join(packageDirectory, "package.json"),
      JSON.stringify({ name: "@earendil-works/pi-coding-agent", bin: { pi: "../escape.js" } }),
    );
    assert.throws(
      () =>
        resolvePiInvocation([], {
          execPath: "/node",
          packageDir: packageDirectory,
          runtimeKind: "node",
        }),
      PiInvocationError,
    );
    assert.throws(
      () =>
        resolvePiInvocation([], {
          execPath: "/other",
          packageDir: join(root, "missing"),
          runtimeKind: "unsupported",
        }),
      PiInvocationError,
    );
  });
});
