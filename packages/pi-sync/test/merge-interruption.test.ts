import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test, vi } from "vitest";
import { mergeJournalPath, readMergeJournal } from "../src/engine/recovery/merge-journal.js";
import { readStateForConfig, statePathForConfig } from "../src/engine/state/sync-state-store.js";
import { syncBoth } from "../src/engine/sync/sync-mutations.js";
import { withTempHome } from "./helpers.js";
import { createMergeFixture, mergeOptions } from "./merged-sync-fixture.js";

for (const stop of ["publication", "apply", "baseline", "retirement", "insufficient"] as const) {
  test(`merge recovery after interruption: ${stop}`, () =>
    withTempHome(async (root) => {
      const f = await createMergeFixture(root);
      const file = join(root, "AGENTS.md");
      await fs.writeFile(join(root, "settings.json"), '{"theme":"mine"}\n');
      await f.remoteEdit("AGENTS.md", "incoming\n");
      const before = await readStateForConfig(f.config);
      const run = () => syncBoth(f.ctx, mergeOptions, () => f.backend);
      const recover = () => syncBoth(f.ctx, { ...mergeOptions, recoveryOnly: true }, () => f.backend);
      const publish = vi.spyOn(f.backend, "publishSnapshot");
      if (stop === "publication" || stop === "insufficient") f.backend.failNextPublicationAfterCommit = true;
      if (stop === "retirement") publish.mockRejectedValueOnce(new Error("interrupted before commit"));
      const rename = fs.rename.bind(fs);
      const remove = fs.rm.bind(fs);
      const write = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
        if (stop === "apply" && to === statePathForConfig(f.config)) throw new Error("interrupted after apply");
        return rename(from, to);
      });
      const clear = vi.spyOn(fs, "rm").mockImplementation(async (target, opts) => {
        if (stop === "baseline" && target === mergeJournalPath(f.config)) throw new Error("interrupted before cleanup");
        return remove(target, opts);
      });
      try {
        await assert.rejects(run(), /interrupted|publication|verification/i);
      } finally {
        write.mockRestore();
        clear.mockRestore();
      }
      const evidence = await readMergeJournal(f.config);
      assert.ok(evidence);
      const head = await f.backend.readHead();
      assert.ok(head);
      const applied = stop === "apply" || stop === "baseline";
      assert.equal(await fs.readFile(file, "utf8"), applied ? "incoming\n" : "original instructions\n");
      const state = await readStateForConfig(f.config);
      if (stop === "baseline") assert.equal(state.lastAppliedSnapshot, head.snapshotId);
      else assert.deepEqual(state, before);
      if (stop === "baseline" || stop === "insufficient") await fs.writeFile(file, "newer edit\n");
      if (stop === "insufficient") {
        for (let attempt = 0; attempt < 2; attempt++) {
          await assert.rejects(recover(), /changed|different|preserve|review/i);
          assert.deepEqual(await readMergeJournal(f.config), evidence);
          assert.deepEqual(await readStateForConfig(f.config), before);
          assert.equal(await fs.readFile(file, "utf8"), "newer edit\n");
        }
      } else {
        assert.equal(await recover(), stop === "retirement" ? "cancelled" : "applied");
        assert.equal(await readMergeJournal(f.config), undefined);
        const accepted = await readStateForConfig(f.config);
        if (stop === "retirement") assert.deepEqual(accepted, before);
        else assert.equal(accepted.lastAppliedSnapshot, head.snapshotId);
        await assert.rejects(recover(), /pending merge journal changed/i);
        assert.deepEqual(await readStateForConfig(f.config), accepted);
        assert.equal(
          await fs.readFile(file, "utf8"),
          stop === "retirement" ? "original instructions\n" : stop === "baseline" ? "newer edit\n" : "incoming\n",
        );
      }
      assert.deepEqual(await f.backend.readHead(), head);
      assert.equal(publish.mock.calls.length, 1);
      await fs.access(evidence.backup);
    }));
}
