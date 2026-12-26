#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { npmInvocation } from "./npm-invocation.mjs";
import { changedFilesSince, selectAffectedTests } from "./select-affected-tests.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const syncShards = new Map(["1/3", "2/3", "3/3"].map((part) => [`pi-sync:${part}`, part]));

export function runTests({
  args = [],
  root = repositoryRoot,
  env = process.env,
  execute = spawnSync,
  log = console.log,
} = {}) {
  const outDir = path.join(root, "node_modules", ".cache", "pi-extensions-test");
  const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
  const vitest = path.join(root, "node_modules", "vitest", "vitest.mjs");
  // Diagnostics are advisory: an unlink failure must not replace a command's exit status.
  try {
    fs.rmSync(path.join(root, "node_modules", ".cache", "pi-extensions-test-report.json"), { force: true });
  } catch {
    console.warn("Could not clear the previous test timing report; it may be stale.");
  }
  const prepareCI = args.length === 1 && args[0] === "--prepare-ci";
  if (args.length === 2 && args[0] === "--ci-shard") {
    const part = syncShards.get(args[1]);
    const shard = part ? "pi-sync" : args[1];
    const directory = shard === "root" ? "test" : isWorkspaceDirectory(shard) ? `packages/${shard}/test` : undefined;
    if (!directory || !hasTestFile(path.join(root, directory))) {
      console.error(`No test files for CI shard: ${JSON.stringify(shard)}.`);
      return 1;
    }
    if (!fs.statSync(outDir, { throwIfNoEntry: false })?.isDirectory()) {
      console.error("Missing compiled CI test inputs; restore the check job artifact first.");
      return 1;
    }
    if (part) return runVitest([`--shard=${part}`], directory);
    // Keep subprocess-heavy tests from competing for CPU on hosted runners.
    const serial = ["pi-illustrate", "pi-inspect", "pi-starship", "pi-ticker"].includes(shard);
    return runVitest(serial ? ["--no-file-parallelism"] : [], directory);
  }
  if (args.length > 0 && !prepareCI) {
    console.error("Expected no arguments, --prepare-ci, or --ci-shard <root|package-directory|pi-sync:N/3>.");
    return 1;
  }
  if (prepareCI && !env.GITHUB_OUTPUT) {
    console.error("Expected GITHUB_OUTPUT when preparing CI tests.");
    return 1;
  }

  const missingTests = activeExtensionDirectories(path.join(root, "packages"))
    .filter((extensionDir) => !hasTestFile(path.join(extensionDir, "test")))
    .map((extensionDir) => path.relative(root, extensionDir));
  if (missingTests.length > 0) {
    console.error(`Missing test files for active extension(s): ${missingTests.join(", ")}`);
    return 1;
  }

  const selection = testSelection(root, env);
  if (selection.mode === "skip") {
    log(`Skipping tests: ${selection.reason}.`);
    if (prepareCI) writeCIPlan(env.GITHUB_OUTPUT, false, []);
    return 0;
  }
  log(
    selection.mode === "full"
      ? `Running the full test suite: ${selection.reason}.`
      : `Running affected tests for ${selection.workspaceDirectories.join(", ") || "root only"}: ${selection.reason}.`,
  );

  function run(stage, command, args, commandEnv = env) {
    const started = performance.now();
    const result = execute(command, args, { cwd: root, stdio: "inherit", env: commandEnv });
    const failed = result.error || result.status !== 0;
    log(`[test timing] ${stage}: ${(performance.now() - started).toFixed(0)} ms${failed ? " (failed)" : ""}`);
    if (result.error) console.error(result.error.message);
    return result.error ? 1 : (result.status ?? 1);
  }

  if (env.PI_EXTENSIONS_BUILD_READY !== "1") {
    const status = run("Build", ...npmInvocation(["run", "build"], env));
    if (status !== 0) return status;
  } else log("[test timing] Build: reused successful prerequisite output");

  fs.rmSync(outDir, { recursive: true, force: true });
  const compilationStatus = run("Test compilation", process.execPath, [tsc, "-p", "tsconfig.test.json"]);
  if (compilationStatus !== 0) return compilationStatus;

  if (prepareCI) {
    const candidates =
      selection.mode === "full"
        ? fs
            .readdirSync(path.join(root, "packages"), { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
        : selection.workspaceDirectories;
    const packages = candidates.filter((directory) => hasTestFile(path.join(root, "packages", directory, "test")));
    if (packages.some((directory) => !isWorkspaceDirectory(directory))) {
      console.error("Invalid workspace test directory in CI plan.");
      return 1;
    }
    if (selection.includeRootTests && !hasTestFile(path.join(root, "test"))) {
      console.error("No selected root test files found.");
      return 1;
    }
    writeCIPlan(env.GITHUB_OUTPUT, selection.includeRootTests, packages.sort());
    return 0;
  }

  const sourceTestFiles = [
    ...findFiles(path.join(root, "test"), ".test.ts"),
    ...findFiles(path.join(root, "packages"), ".test.ts"),
  ];
  const testFiles = sourceTestFiles.filter((testFile) => selectedTestFile(testFile, selection, root));
  if (testFiles.length === 0) {
    console.error("No selected test files found.");
    return 1;
  }

  // Full-suite discovery belongs to Vitest's configured projects, not a Windows-sized argv inventory.
  return runVitest(selection.mode === "full" ? [] : testFiles);

  function runVitest(vitestArgs, directory) {
    const canonicalTempDir = fs.realpathSync(os.tmpdir());
    return run("Vitest", process.execPath, [vitest, "run", ...vitestArgs], {
      ...env,
      PI_EXTENSIONS_TEST_DIRECTORY: directory,
      // Cache bytecode, not module instances: isolated forks keep fresh runtime state.
      // Honor Node's overrides and do not opt external V8 coverage into less precise
      // source positions. Vitest also disables caching in its precise-coverage workers
      // and flushes each fork's cache before teardown.
      NODE_COMPILE_CACHE:
        env.NODE_COMPILE_CACHE ??
        (env.NODE_V8_COVERAGE === undefined
          ? path.join(root, "node_modules", ".cache", "pi-extensions-node-compile-cache")
          : undefined),
      TMPDIR: canonicalTempDir,
      TMP: canonicalTempDir,
      TEMP: canonicalTempDir,
    });
  }
}

function isWorkspaceDirectory(directory) {
  return /^pi-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(directory);
}

function writeCIPlan(output, testRoot, packages) {
  const jobs = packages.includes("pi-sync")
    ? [...syncShards.keys(), ...packages.filter((name) => name !== "pi-sync")]
    : packages;
  fs.appendFileSync(output, `test-root=${testRoot}\npackages=${JSON.stringify(jobs)}\n`);
}

function testSelection(root, env) {
  const base = env.PI_EXTENSIONS_TEST_BASE;
  if (!base) return fullSelection("no affected-test base was provided");
  try {
    return selectAffectedTests(root, changedFilesSince(root, base));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Could not select affected tests (${message}); falling back to the full suite.`);
    return fullSelection("affected-test selection failed");
  }
}

function fullSelection(reason) {
  return { mode: "full", includeRootTests: true, workspaceDirectories: [], reason };
}

function selectedTestFile(testFile, selection, root) {
  if (selection.mode === "full") return true;
  const relativePath = path.relative(root, testFile).split(path.sep).join("/");
  if (selection.includeRootTests && relativePath.startsWith("test/")) return true;
  return selection.workspaceDirectories.some((directoryName) =>
    relativePath.startsWith(`packages/${directoryName}/test/`),
  );
}

function activeExtensionDirectories(directory) {
  const directories = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules") continue;
    const entryPath = path.join(directory, entry.name);
    const manifestPath = path.join(entryPath, "package.json");
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (manifest.pi?.extensions !== undefined) directories.push(entryPath);
      continue;
    }
    directories.push(...activeExtensionDirectories(entryPath));
  }
  return directories.sort();
}

function hasTestFile(directory) {
  return findFiles(directory, ".test.ts").length > 0;
}

function findFiles(directory, suffix) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...findFiles(entryPath, suffix));
    else if (entry.isFile() && entry.name.endsWith(suffix)) files.push(entryPath);
  }
  return files.sort();
}

if (import.meta.main) {
  process.exitCode = runTests({ args: process.argv.slice(2) });
}
