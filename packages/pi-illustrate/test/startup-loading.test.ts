import { resolve } from "node:path";
import { sanitizeTerminalText as sanitizeFromRoot } from "@narumitw/pi-tui-kit";
import { sanitizeTerminalText } from "@narumitw/pi-tui-kit/terminal-text";
import { build } from "esbuild";
import { expect, it } from "vitest";

it("keeps the Kit root, settings UI, and native worker out of the eager source graph", async () => {
  const entry = "src/index.ts";
  const { metafile } = await build({
    absWorkingDir: resolve("packages/pi-illustrate"),
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    treeShaking: false,
    metafile: true,
    write: false,
  });
  const files = new Set<string>();
  const externals = new Set<string>();
  function visit(path: string): void {
    if (files.has(path)) return;
    files.add(path);
    const input = metafile.inputs[path];
    if (!input) throw new Error(`Missing source graph input: ${path}`);
    for (const dependency of input.imports) {
      if (dependency.kind === "dynamic-import") continue;
      if (dependency.external) externals.add(dependency.path);
      else visit(dependency.path);
    }
  }
  visit(entry);

  expect([...externals].filter((path) => path.startsWith("@narumitw/pi-tui-kit"))).toEqual([
    "@narumitw/pi-tui-kit/terminal-text",
  ]);
  for (const path of ["src/menu.ts", "src/settings-screen.ts", "src/render-worker.mjs"])
    expect(files.has(path), path).toBe(false);
  for (const path of ["@resvg/resvg-js", "@xmldom/xmldom", "css-tree", "pele"])
    expect(externals.has(path), path).toBe(false);
});

it("uses the same sanitizer as the Kit root", () => {
  expect(sanitizeTerminalText).toBe(sanitizeFromRoot);
});
