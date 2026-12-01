import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { expect, test } from "vitest";
import { registerRuntimeBuilderContract } from "../../../test/runtime-builder-contract.js";

const lazyInputs = ["src/settings-menu.ts", "src/prompt-hint-editor.ts"];
const lazyExternals = ["@narumitw/pi-tui-kit", "diff", "sharp"];
const { packageRoot, loadBuilder } = registerRuntimeBuilderContract({
  packageId: "pi-inline",
  forbiddenEagerInputs: lazyInputs,
  forbiddenEagerExternals: lazyExternals,
});

const entry = "src/index.ts";
const worker = "image-thumbnail-worker.mjs";

test("the source keeps settings and the native worker outside the eager graph", async () => {
  const { metafile } = await build({
    absWorkingDir: packageRoot,
    entryPoints: [entry],
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    metafile: true,
    treeShaking: false,
    write: false,
  });
  const visited = new Set<string>();
  const externals = new Set<string>();
  function visit(path: string) {
    if (visited.has(path)) return;
    visited.add(path);
    const input = metafile.inputs[path];
    if (!input) throw new Error(`Missing source graph input: ${path}`);
    for (const dependency of input.imports) {
      if (dependency.kind === "dynamic-import") continue;
      if (dependency.external) externals.add(dependency.path);
      else visit(dependency.path);
    }
  }
  visit(entry);
  for (const path of lazyInputs) expect(metafile.inputs[path], path).toBeDefined();
  for (const path of [...lazyInputs, `src/${worker}`]) expect(visited.has(path), path).toBe(false);
  for (const dependency of lazyExternals) {
    expect(
      [...externals].some((path) => path === dependency || path.startsWith(`${dependency}/`)),
      dependency,
    ).toBe(false);
  }
});

test("rejects generated inputs outside the package source", async () => {
  const builder = await loadBuilder();
  expect(() =>
    builder.validateEagerGraph({
      outputs: { "dist/index.ts": { entryPoint: entry, inputs: { [entry]: {}, "../outside/src/helper.ts": {} } } },
    }),
  ).toThrow("Bundled non-package source");
});

async function outputFixture(onTestFinished: (callback: () => Promise<void>) => void) {
  const builder = await loadBuilder();
  const root = await mkdtemp(join(packageRoot, ".pi-inline-build-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const output = join(root, "dist");
  await builder.buildRuntime({ outputDirectory: output });
  return { builder, output };
}

test("validates the emitted native worker and its exact URL from the generated entry", async ({ onTestFinished }) => {
  const { builder, output } = await outputFixture(onTestFinished);
  const workerPath = join(output, worker);
  const native = await readFile(join(packageRoot, "src", worker));
  expect(await readFile(workerPath)).toEqual(native);
  await rm(workerPath);
  await expect(builder.validateGeneratedFiles(output)).rejects.toMatchObject({ code: "ENOENT", path: workerPath });
  await writeFile(workerPath, "// Replaced worker");
  await expect(builder.validateGeneratedFiles(output)).rejects.toThrow("does not match its native source");
  await writeFile(workerPath, native);
  const indexPath = join(output, "index.ts");
  const generated = await readFile(indexPath, "utf8");
  await writeFile(indexPath, generated.replace(`"./${worker}"`, `"./chunks/${worker}"`));
  await expect(builder.validateGeneratedFiles(output)).rejects.toThrow("Expected the thumbnail worker URL");
});

test.for(["source", "generated"] as const)(
  "opens the lazy settings UI and renders the worker's thumbnail through real Jiti (%s)",
  async (kind, { onTestFinished }) => {
    const extension =
      kind === "source" ? join(packageRoot, entry) : join((await outputFixture(onTestFinished)).output, "index.ts");
    const smoke = promisify(execFile)(
      process.execPath,
      [join(packageRoot, "test/installed-artifact-smoke.mjs"), extension],
      { env: { ...process.env, NODE_PATH: undefined } },
    );
    onTestFinished(async () => {
      if (smoke.child.exitCode === null && smoke.child.signalCode === null) smoke.child.kill();
      await smoke.catch(() => undefined);
    });
    smoke.child.stdin?.end();
    const { stdout, stderr } = await smoke;
    expect(stderr).toBe("");
    expect(stdout).toContain("Inline Jiti settings and native image preview passed.");
  },
);
