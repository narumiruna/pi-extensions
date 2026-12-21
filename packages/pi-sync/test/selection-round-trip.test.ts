import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { GitSyncBackend } from "../src/engine/backends/git/git-backend.js";
import { loadConfig } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { createSnapshot } from "../src/engine/snapshot/snapshot.js";
import { preflightSnapshotApply } from "../src/engine/snapshot/snapshot-apply.js";
import { decodeSnapshot } from "../src/engine/snapshot/snapshot-codec.js";
import { readStateForConfig } from "../src/engine/state/sync-state-store.js";
import { readRemoteSnapshot } from "../src/engine/sync/remote-snapshot.js";
import { pull, push, rollback } from "../src/engine/sync/sync-mutations.js";
import {
  fileHashMap,
  hasLocalChanges,
  hasRemoteChanges,
  stateHashMapForConfig,
} from "../src/engine/sync/sync-state.js";
import { createBareRemote } from "./git-test-helpers.js";
import { registerFixtureCleanup, withTempHome } from "./helpers.js";
import { mergeOptions as options } from "./merge-options.js";

async function fixture(root: string, include: string[]) {
  await fs.mkdir(root, { recursive: true });
  const settings = {
    version: 10,
    activeSyncSetup: "demo",
    onSwitch: "ask-before-pull",
    storageConnections: { test: { type: "git", remote: "https://example.invalid/demo.git" } },
    syncSetups: {
      demo: {
        storage: { connection: "test", path: "demo", branch: "demo" },
        sync: { onStartup: "off", onShutdown: "off", include },
      },
    },
  };
  await fs.writeFile(localConfigPath(), JSON.stringify(settings));
  const config = await loadConfig();
  const git = createBareRemote();
  registerFixtureCleanup(() => fs.rm(git.root, { recursive: true, force: true }));
  const backend = config.backend;
  assert.equal(backend.type, "git");
  const factory = () =>
    new GitSyncBackend(
      { ...backend, profile: { kind: "git", remote: git.remote } },
      { allowLocalRemotes: true, cacheRoot: path.join(git.root, "cache") },
    );
  const { ctx } = createMockContext({ hasUI: true, mode: "rpc" });
  return { ctx, config, factory, capture: () => createSnapshot(config.snapshotIdentity, config) };
}

async function backup(root: string) {
  const dir = path.join(root, "pi-sync/backups");
  const files = await fs.readdir(dir);
  assert.equal(files.length, 1);
  return decodeSnapshot(await fs.readFile(path.join(dir, files[0])));
}

for (const child of [false, true]) {
  test(`legacy skills Pull leaves skills2 and skills22 untouched (${child ? "with" : "without"} skills/a)`, () =>
    withTempHome(async (root) => {
      const { ctx, config, factory, capture } = await fixture(root, ["skills"]);
      const sibling = path.join(root, "skills2");
      const control = path.join(root, "skills22");
      const selected = path.join(root, "skills/a");
      await fs.writeFile(sibling, "on disk");
      await fs.writeFile(control, "control");
      if (child) {
        await fs.mkdir(path.dirname(selected));
        await fs.writeFile(selected, "remote skill");
      }
      const legacy = await createSnapshot(config.snapshotIdentity, { include: ["skills", "skills2", "skills22"] });
      assert.equal(legacy.version, 1);
      delete legacy.selection;
      const { head } = await factory().publishSnapshot(legacy, { kind: "missing" });
      await fs.writeFile(sibling, "local edit");
      await fs.writeFile(control, "untouched");
      if (child) await fs.writeFile(selected, "local skill");
      const before = await capture();
      const { snapshot, selectionState } = await readRemoteSnapshot(factory(), config);
      assert.equal(selectionState?.kind, "legacy");
      assert.ok(snapshot);
      const plan = preflightSnapshotApply(root, snapshot, before, config);
      assert.equal(await pull(ctx, options, factory), "applied");
      const state = await readStateForConfig(config);
      const after = await capture();
      const expected = legacy.files.filter((file) => file.path === "skills/a");
      assert.deepEqual((await backup(root)).files, before.files);
      assert.deepEqual(
        before.files.map((file) => file.path),
        child ? ["skills/a"] : [],
      );
      assert.deepEqual(
        {
          sibling: await fs.readFile(sibling, "utf8"),
          control: await fs.readFile(control, "utf8"),
          writes: plan.writes.map((write) => write.target),
          deletes: plan.deletes,
          hashes: state.lastFileHashes,
          localChanges: hasLocalChanges(after, state, config),
        },
        {
          sibling: "local edit",
          control: "untouched",
          writes: child ? [selected] : [],
          deletes: [],
          hashes: fileHashMap({ files: expected }),
          localChanges: false,
        },
      );
      assert.deepEqual(snapshot.files, expected);
      assert.deepEqual(after.files, expected);
      assert.deepEqual((await factory().readSnapshot(head.snapshotRef)).files, legacy.files);
    }));
}

test("notes/ survives unchanged Push and repeated Pull with the stored spelling and hashes", () =>
  withTempHome(async (root) => {
    const { ctx, config, factory, capture } = await fixture(root, ["notes/"]);
    const file = path.join(root, "notes/a");
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(file, "x");
    assert.equal(await push(ctx, options, undefined, factory), "applied");
    const { head, snapshot, selectionState } = await readRemoteSnapshot(factory(), config);
    assert.ok(head && snapshot);
    const raw = await factory().readSnapshot(head.snapshotRef);
    const local = await capture();
    const state = await readStateForConfig(config);
    assert.deepEqual(raw.selection?.include, ["notes/"]);
    assert.equal(selectionState?.kind, "same");
    assert.equal(state.lastAppliedSnapshot, raw.id);
    assert.deepEqual(state.include, ["notes/"]);
    assert.deepEqual(
      raw.files.map((entry) => entry.path),
      ["notes/a"],
    );
    assert.deepEqual(raw.files, local.files);
    assert.deepEqual(state.lastFileHashes, fileHashMap(raw));
    const plan = preflightSnapshotApply(root, snapshot, local, config);
    assert.equal(await pull(ctx, options, factory), "applied");
    assert.deepEqual((await backup(root)).files, raw.files);
    assert.deepEqual(
      {
        exists: existsSync(file),
        deletes: plan.deletes,
        projected: fileHashMap(snapshot),
        accepted: stateHashMapForConfig(state, config),
        localChanges: hasLocalChanges(local, state, config),
        remoteChanges: hasRemoteChanges(snapshot, state, config),
      },
      {
        exists: true,
        deletes: [],
        projected: state.lastFileHashes,
        accepted: state.lastFileHashes,
        localChanges: false,
        remoteChanges: false,
      },
    );
    assert.equal(await pull(ctx, options, factory), "applied");
    assert.equal(await fs.readFile(file, "utf8"), "x");
    const accepted = await readStateForConfig(config);
    assert.deepEqual(accepted.include, ["notes/"]);
    assert.deepEqual(accepted.lastFileHashes, state.lastFileHashes);
    assert.equal(hasLocalChanges(await capture(), accepted, config), false);
    assert.deepEqual(await factory().readHead(), head);
  }));

test("Pull creates a missing notes/ directory and rollback restores the historical child", () =>
  withTempHome(async (root) => {
    const { ctx, config, factory, capture } = await fixture(root, ["notes/"]);
    const file = path.join(root, "notes/a");
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(file, "first");
    const first = await capture();
    const { head } = await factory().publishSnapshot(first, { kind: "missing" });
    await fs.rm(path.dirname(file), { recursive: true });
    assert.equal(await pull(ctx, options, factory), "applied");
    assert.equal(await fs.readFile(file, "utf8"), "first");
    await fs.writeFile(file, "second");
    assert.equal(await push(ctx, options, undefined, factory), "applied");
    await rollback(ctx, { ...options, args: [head.snapshotRef] }, factory);
    assert.equal(await fs.readFile(file, "utf8"), "first");
    const restored = await factory().readHead();
    assert.ok(restored);
    assert.notEqual(restored.snapshotRef, head.snapshotRef);
    const raw = await factory().readSnapshot(restored.snapshotRef);
    assert.deepEqual(raw.selection, first.selection);
    assert.deepEqual(raw.files, first.files);
    const state = await readStateForConfig(config);
    assert.equal(state.lastAppliedSnapshot, raw.id);
    assert.deepEqual(state.include, ["notes/"]);
    assert.deepEqual(state.lastFileHashes, fileHashMap(first));
    assert.equal(hasLocalChanges(await capture(), state, config), false);
  }));
