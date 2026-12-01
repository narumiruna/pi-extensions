import assert from "node:assert/strict";
import { build, type Metafile } from "esbuild";
import { test } from "vitest";

const source = "packages/pi-sync-daemon/src/";

function eagerGraph(inputs: Metafile["inputs"], entry: string) {
  const files = new Set<string>();
  const external = new Set<string>();
  function visit(file: string) {
    if (files.has(file)) return;
    files.add(file);
    for (const edge of inputs[file].imports) {
      if (edge.kind === "dynamic-import") continue;
      if (edge.external) external.add(edge.path);
      else visit(edge.path);
    }
  }
  visit(source + entry);
  return { files, external };
}

test("public client excludes first-use implementations and child-only dependencies", async () => {
  const { metafile } = await build({
    entryPoints: [`${source}index.ts`, `${source}cli.ts`],
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    outdir: "out",
    write: false,
    metafile: true,
  });
  assert.ok(metafile);
  const { inputs } = metafile;
  const client = eagerGraph(inputs, "index.ts");
  for (const name of ["client-transport.ts", "daemon-startup.ts", "identity.ts", "session-presence.ts"])
    assert.ok(client.files.has(source + name), name);
  assert.deepEqual(
    [...client.files].filter((file) => file.startsWith(`${source}engine/`)),
    [],
  );
  for (const name of ["paged-review.ts", "daemon-recovery.ts", "daemon-status.ts", "lifecycle-log.ts"])
    assert.ok(inputs[source + name], name);
  for (const name of [
    "paged-review.ts",
    "daemon-recovery.ts",
    "daemon-status.ts",
    "lifecycle-log.ts",
    "engine-service.ts",
    "server.ts",
    "resolver-host.ts",
  ])
    assert.equal(client.files.has(source + name), false, name);
  assert.deepEqual([...client.external].filter((name) => !name.startsWith("node:")).sort(), [
    "proper-lockfile",
    "semver",
  ]);

  const cli = eagerGraph(inputs, "cli.ts");
  for (const name of ["daemon-startup.ts", "daemon-status.ts", "engine-service.ts", "server.ts", "paged-review.ts"])
    assert.equal(cli.files.has(source + name), false, name);
  assert.equal(cli.external.has("proper-lockfile"), false);
});
