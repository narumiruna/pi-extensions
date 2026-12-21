import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { loadConfig } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { createSnapshot } from "../src/engine/snapshot/snapshot.js";
import { readStateForConfig } from "../src/engine/state/sync-state-store.js";
import { pull, rollback } from "../src/engine/sync/sync-mutations.js";
import { hasLocalChanges } from "../src/engine/sync/sync-state.js";
import { v3S3Settings, withTempHome } from "./helpers.js";
import { MemorySyncBackend } from "./memory-sync-backend.js";
import { mergeOptions } from "./merge-options.js";

async function fixture(root: string, useDefault = false) {
  await fs.mkdir(root, { recursive: true });
  const include = ["settings.json", "AGENTS.md", "sessions"];
  await fs.writeFile(localConfigPath(), JSON.stringify(v3S3Settings({ include })));
  const config = await loadConfig();
  const scan = () => createSnapshot(config.snapshotIdentity, config);
  const settings = path.join(root, "settings.json");
  const agents = path.join(root, "AGENTS.md");
  const oldDir = path.join(path.dirname(root), "old");
  const newDir = useDefault ? path.join(root, "sessions") : path.join(path.dirname(root), "new");
  const source = path.join(oldDir, "old.jsonl");
  const destination = path.join(newDir, "new.jsonl");
  await fs.mkdir(newDir);
  await fs.writeFile(settings, JSON.stringify(useDefault ? {} : { sessionDir: newDir }));
  await fs.writeFile(destination, "incoming");
  const remote = await scan();
  const backend = new MemorySyncBackend();
  await backend.publishSnapshot(remote, { kind: "missing" });
  await fs.unlink(destination);
  await fs.mkdir(oldDir);
  await fs.writeFile(source, "original");
  await fs.writeFile(settings, JSON.stringify({ sessionDir: oldDir }));
  await fs.writeFile(agents, "to delete");
  const local = await scan();
  const run = (direction: "pull" | "rollback") => {
    const { ctx } = createMockContext({ mode: "rpc" });
    return direction === "pull"
      ? pull(ctx, mergeOptions, () => backend)
      : rollback(ctx, { ...mergeOptions, args: [remote.id] }, () => backend);
  };
  return { config, scan, agents, source, destination, backend, local, run };
}

for (const direction of ["pull", "rollback"] as const) {
  for (const target of ["custom", "default", "already synced"] as const)
    test(`${direction} with a selected deletion can switch session roots: ${target}`, () =>
      withTempHome(async (root) => {
        const f = await fixture(root, target === "default");
        if (target === "already synced") await fs.writeFile(f.destination, "incoming");
        await f.run(direction);
        assert.equal(await fs.readFile(f.source, "utf8"), "original");
        assert.equal(await fs.readFile(f.destination, "utf8"), "incoming");
        await assert.rejects(fs.access(f.agents), { code: "ENOENT" });
        const dir = path.join(root, "pi-sync/backups");
        const [backup] = await fs.readdir(dir);
        assert.ok(backup);
        assert.deepEqual(
          JSON.parse(gunzipSync(await fs.readFile(path.join(dir, backup))).toString()).files,
          f.local.files,
        );
        assert.equal(hasLocalChanges(await f.scan(), await readStateForConfig(f.config), f.config), false);
      }));

  for (const changed of ["source", "destination"] as const)
    test(`${direction} refuses a ${changed} session edit during the deletion backup`, () =>
      withTempHome(async (root) => {
        const f = await fixture(root);
        const head = await f.backend.readHead();
        const state = await readStateForConfig(f.config);
        const open = fs.open.bind(fs);
        const spy = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
          if (String(args[0]).endsWith(".json.gz") && args[1] === "wx") await fs.writeFile(f[changed], "newer");
          return open(...args);
        });
        try {
          await assert.rejects(
            f.run(direction),
            changed === "source" ? /Reviewed local files changed/ : /unreviewed sessions/,
          );
        } finally {
          spy.mockRestore();
        }
        assert.equal(await fs.readFile(f[changed], "utf8"), "newer");
        assert.equal(await fs.readFile(f.agents, "utf8"), "to delete");
        assert.deepEqual(await readStateForConfig(f.config), state);
        assert.deepEqual(await f.backend.readHead(), head);
      }));
}
