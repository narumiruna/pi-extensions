import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { configuredSnapshotPathMatcher } from "../src/engine/policy/directory.js";
import { BUILT_IN_SYNC_ROOTS, normalizeSyncInclude } from "../src/engine/policy/include.js";
import { inspectRemoteSelection, sameSnapshotSelection, selectionForSnapshot } from "../src/engine/policy/selection.js";
import { loadConfig } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { collectFiles, filterSnapshotForConfigPolicy } from "../src/engine/snapshot/snapshot.js";
import { preflightSnapshotApply } from "../src/engine/snapshot/snapshot-apply.js";
import { decodeSnapshot } from "../src/engine/snapshot/snapshot-codec.js";
import { readStateForConfig } from "../src/engine/state/sync-state-store.js";
import { pull, push, rollback } from "../src/engine/sync/sync-mutations.js";
import { fileHashMap, stateHashMapForConfig } from "../src/engine/sync/sync-state.js";
import { snapshot, v3S3Settings, withTempHome } from "./helpers.js";
import { MemorySyncBackend } from "./memory-sync-backend.js";
import { mergeOptions as options } from "./merge-options.js";

test("built-in directories require a child; explicit custom siblings and built-in files still match", () => {
  for (const root of ["skills", "prompts", "themes", "extensions"]) {
    const matches = configuredSnapshotPathMatcher({ include: [root], exclude: [`${root}/private`] });
    assert.equal(matches(root), false);
    assert.equal(matches(`${root}2`), false);
    assert.equal(matches(`${root}2/a`), false);
    assert.equal(matches(`${root}/a`), true);
    assert.equal(matches(`${root}/deep/a`), true);
    assert.equal(matches(`${root}/private/a`), false);
  }
  const matches = configuredSnapshotPathMatcher({ include: ["skills", "skills2", "AGENTS.md", "custom.txt"] });
  assert.equal(matches("skills2"), true);
  assert.equal(matches("skills2/a"), true);
  assert.equal(matches("skills22"), false);
  assert.equal(matches("agents.md"), true);
  assert.equal(matches("AGENTS.md/a"), false);
  assert.equal(matches("settings.json"), false);
  assert.equal(matches("CUSTOM.txt"), true);
});

test("directory-only includes preserve metadata, exclusions and component boundaries in projection and state", () => {
  const config = { include: ["notes/", "archive/Notes/"], exclude: ["notes/private", "**/*.tmp"] };
  const input = snapshot(
    [
      "notes",
      "notes2/a",
      "notes/a",
      "notes/private/a",
      "notes/a.tmp",
      "archive/Notes",
      "archive/Notes2/a",
      "archive/notes/deep/a",
      "sessions/a.jsonl",
    ].map((key) => ({ path: key, content: Buffer.from(key) })),
  );
  const filtered = filterSnapshotForConfigPolicy(input, config);
  assert.deepEqual(
    filtered.files.map((file) => file.path),
    ["archive/notes/deep/a", "notes/a"],
  );
  const state = { version: 1, profile: input.profile, lastFileHashes: fileHashMap(input) };
  assert.deepEqual(stateHashMapForConfig(state, config), fileHashMap(filtered));
  assert.deepEqual(filtered.selection?.include, config.include);
  assert.equal(inspectRemoteSelection(config.include, filtered, config.exclude).kind, "same");
  assert.equal(inspectRemoteSelection(["notes", "archive/Notes/"], filtered, config.exclude).kind, "different");
  assert.equal(sameSnapshotSelection(selectionForSnapshot(["notes/"]), selectionForSnapshot(["notes"])), false);
});

test("trailing separators do not bypass duplicate, reserved or unsafe include checks", () => {
  assert.throws(() => normalizeSyncInclude(["notes/", " NOTES/ "]), /duplicate/);
  for (const include of [
    ["notes/", "notes"],
    ["notes", "NOTES/"],
  ])
    assert.throws(() => normalizeSyncInclude(include), /overlapping/);
  for (const root of [...BUILT_IN_SYNC_ROOTS, "sessions"])
    assert.throws(() => normalizeSyncInclude([`${root.toUpperCase()}/`]), /canonical/);
  assert.throws(() => normalizeSyncInclude(["notes//"]), /safe agent-relative/);
  assert.throws(() => configuredSnapshotPathMatcher({ include: ["./"] }), /safe agent-relative/);
});

test("old overlapping selections decode unchanged but cannot select files in either order", async () => {
  for (const [parent, child] of [
    ["notes/", "notes/a"],
    ["archive/Notes/", "archive/notes/a/b/"],
  ]) {
    for (const include of [
      [parent, child],
      [child, parent],
    ]) {
      const selection = { version: 1 as const, include };
      const decoded = await decodeSnapshot(gzipSync(JSON.stringify({ ...snapshot([]), selection })));
      assert.deepEqual(decoded.selection, selection);
      assert.ok(sameSnapshotSelection(decoded.selection, selection));
      assert.throws(
        () => configuredSnapshotPathMatcher({ include }),
        (error: unknown) => {
          assert.match(String(error), /overlapping sync\.include/);
          assert.ok(String(error).includes(`${parent} and ${child}`));
          return true;
        },
      );
    }
  }
});

async function prepare(root: string, include: string[]) {
  await fs.mkdir(root, { recursive: true });
  const settings = JSON.stringify(v3S3Settings({ include }));
  await fs.writeFile(localConfigPath(), settings);
  const config = await loadConfig();
  const state = await readStateForConfig(config);
  const backend = new MemorySyncBackend();
  const { ctx } = createMockContext({ hasUI: true, mode: "rpc" });
  return {
    backend,
    pull: () => pull(ctx, options, () => backend),
    push: () => push(ctx, options, undefined, () => backend),
    rollback: (id: string) => rollback(ctx, { ...options, args: [id] }, () => backend),
    async assertUnchanged() {
      assert.equal(await fs.readFile(localConfigPath(), "utf8"), settings);
      assert.deepEqual(await readStateForConfig(config), state);
      await assert.rejects(fs.stat(path.join(root, "pi-sync/backups")), { code: "ENOENT" });
    },
  };
}

test("overlapping rules stop transfers without rewriting old settings or history", () =>
  withTempHome(async (root) => {
    const include = ["notes/", "notes/a"];
    const f = await prepare(root, include);
    const old = { ...snapshot([]), selection: { version: 1 as const, include } };
    const { head } = await f.backend.publishSnapshot(old, { kind: "missing" });
    const conflict = /overlapping sync\.include.*notes\/.*notes\/a/;
    await assert.rejects(f.push(), conflict);
    await assert.rejects(f.pull(), conflict);
    await assert.rejects(f.rollback(head.snapshotRef), conflict);
    assert.deepEqual(await f.backend.readHead(), head);
    assert.deepEqual(await f.backend.readSnapshot(head.snapshotRef), old);
    await f.assertUnchanged();
  }));

test("correcting local rules does not authorize transfers of an overlapping historical selection", () =>
  withTempHome(async (root) => {
    const f = await prepare(root, ["notes/"]);
    const old = { ...snapshot([]), selection: { version: 1 as const, include: ["notes/", "notes/a"] } };
    const { head } = await f.backend.publishSnapshot(old, { kind: "missing" });
    const conflict = /overlapping sync\.include.*notes\/.*notes\/a/;
    await assert.rejects(f.pull(), conflict);
    await assert.rejects(f.rollback(head.snapshotRef), conflict);
    assert.deepEqual(await f.backend.readHead(), head);
    await f.assertUnchanged();
  }));

test("a regular file at a directory-only root stops transfers unless the root is excluded", () =>
  withTempHome(async (root) => {
    const f = await prepare(root, ["notes/"]);
    const target = path.join(root, "notes");
    await fs.writeFile(target, "local");
    assert.deepEqual(await collectFiles(root, { include: ["notes/"], exclude: ["notes"] }), []);
    assert.deepEqual(await collectFiles(root, { include: ["notes/"] }, (key) => key === "notes"), []);
    const conflict = /notes\/.*directory/;
    await assert.rejects(f.push(), conflict);
    assert.equal(await f.backend.readHead(), undefined);
    const incoming = snapshot([{ path: "notes/a", content: Buffer.from("remote") }]);
    const { head } = await f.backend.publishSnapshot(incoming, { kind: "missing" });
    await assert.rejects(f.pull(), conflict);
    await assert.rejects(f.rollback(head.snapshotRef), conflict);
    assert.equal(await fs.readFile(target, "utf8"), "local");
    assert.deepEqual(await f.backend.readHead(), head);
    await f.assertUnchanged();
  }));

test("an incoming file key ending in / fails Pull before backup or deletion", () =>
  withTempHome(async (root) => {
    const f = await prepare(root, ["notes/"]);
    await fs.mkdir(path.join(root, "notes"));
    const target = path.join(root, "notes/a");
    await fs.writeFile(target, "local");
    const invalid = snapshot([{ path: "notes/", content: Buffer.from("remote") }]);
    const { head } = await f.backend.publishSnapshot(invalid, { kind: "missing" });
    await assert.rejects(f.pull(), /unsafe path|separator/i);
    assert.equal(await fs.readFile(target, "utf8"), "local");
    assert.deepEqual(await f.backend.readHead(), head);
    await f.assertUnchanged();
  }));

test("preflight refuses incoming file keys with a trailing separator even without remote filtering", () => {
  const invalid = snapshot([{ path: "notes/a/", content: Buffer.from("remote") }]);
  assert.throws(() => preflightSnapshotApply(".", invalid, snapshot([])), /unsafe path/i);
});
