import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { build, type Metafile } from "esbuild";
import { expect, test } from "vitest";

const packageRoot = "packages/pi-agentfs";

function eagerGraph(inputs: Metafile["inputs"], entry: string) {
  const files = new Set<string>();
  const packages = new Set<string>();
  function visit(file: string) {
    if (files.has(file)) return;
    const input = inputs[file];
    if (!input) throw new Error(`Missing graph input: ${file}`);
    files.add(file);
    for (const edge of input.imports) {
      if (edge.kind === "dynamic-import") continue;
      if (edge.external) packages.add(edge.path);
      else visit(edge.path);
    }
  }
  visit(entry);
  return { files: [...files], packages: [...packages] };
}

test("the declared Pi entry and built SDK entry keep the workspace and interpreter lazy", async () => {
  const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  const entries = [
    { directory: "src", extension: "ts", entry: join(packageRoot, manifest.pi.extensions[0]) },
    { directory: "dist", extension: "js", entry: join(packageRoot, manifest.exports["."].import) },
  ];
  for (const { directory, extension, entry } of entries) {
    const { metafile } = await build({
      entryPoints: [entry],
      bundle: true,
      format: "esm",
      platform: "node",
      packages: "external",
      write: false,
      metafile: true,
    });
    const inputs = metafile.inputs;
    const workspace = `${packageRoot}/${directory}/workspace.${extension}`;
    const graph = eagerGraph(inputs, entry.replaceAll("\\", "/"));
    expect(graph.files).not.toContain(workspace);
    expect(
      graph.packages.filter((name) => /^(?:@tursodatabase\/|agentfs-sdk(?:\/|$)|just-bash(?:\/|$))/.test(name)),
    ).toEqual([]);
    const enabled = eagerGraph(inputs, workspace);
    expect(enabled.packages).toContain("@tursodatabase/database");
    expect(enabled.packages.filter((name) => /^just-bash(?:\/|$)/.test(name))).toEqual([]);
  }
});
