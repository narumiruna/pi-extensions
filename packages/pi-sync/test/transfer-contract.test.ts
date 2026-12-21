import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, vi } from "vitest";
import { configureEngineHost, engineHost } from "../src/engine/host.js";
import { readMergeJournal } from "../src/engine/recovery/merge-journal.js";
import { readMergeAncestor } from "../src/engine/state/merge-baseline-store.js";
import { publicationReceiptPath, readStateForConfig } from "../src/engine/state/sync-state-store.js";
import { syncBoth } from "../src/engine/sync/sync-mutations.js";
import { withEngineFixtureHost } from "./engine-host.js";
import { withTempHome } from "./helpers.js";
import { MemorySyncBackend } from "./memory-sync-backend.js";
import { createMergeFixture, mergeOptions } from "./merged-sync-fixture.js";

for (const allow of [false, true]) {
  test(`merge review: ${allow ? "accept once" : "decline"} preserves exact files and durable evidence`, () =>
    withTempHome(async (root) => {
      const backend = new MemorySyncBackend();
      const f = await createMergeFixture(root, backend);
      const settings = join(root, "settings.json");
      const localEdit = '{"theme":"mine"}\n';
      await writeFile(settings, localEdit);
      const remoteEdit = "remote instructions\n";
      const { head } = await f.remoteEdit("AGENTS.md", remoteEdit);
      const before = await readStateForConfig(f.config);
      const ancestor = await readMergeAncestor(f.config, before, "settings.json");
      const publish = vi.spyOn(backend, "publishSnapshot");
      const review = vi.fn(async () => allow);
      await withEngineFixtureHost(async () => {
        configureEngineHost({ ...engineHost(), review });
        const result = await syncBoth(f.ctx, { ...mergeOptions, yes: false }, () => backend);
        assert.equal(result, allow ? "applied" : "cancelled");
        assert.equal(review.mock.calls.length, 1);
        if (allow) assert.equal(await syncBoth(f.ctx, mergeOptions, () => backend), "applied");
      });
      assert.equal(publish.mock.calls.length, Number(allow));
      const current = await backend.readHead();
      assert.ok(current);
      const after = await readStateForConfig(f.config);
      const accepted = await readMergeAncestor(f.config, after, "settings.json");
      if (allow) {
        assert.equal(after.lastAppliedSnapshot, current.snapshotId);
        assert.equal(after.lastRemoteRevision, current.revision);
        assert.notDeepEqual(accepted, ancestor);
        const uploaded = await backend.readSnapshot(current.snapshotRef);
        const file = uploaded.files.find((file) => file.path === "settings.json");
        assert.ok(file);
        assert.deepEqual(accepted, Buffer.from(file.contentBase64, "base64"));
      } else {
        assert.deepEqual(after, before);
        assert.deepEqual(accepted, ancestor);
        assert.deepEqual(current, head);
      }
      assert.equal(await readFile(settings, "utf8"), localEdit);
      assert.equal(await readFile(join(root, "AGENTS.md"), "utf8"), allow ? remoteEdit : "original instructions\n");
      assert.equal(await readMergeJournal(f.config), undefined);
      await assert.rejects(readFile(publicationReceiptPath(f.config)), { code: "ENOENT" });
    }));
}
