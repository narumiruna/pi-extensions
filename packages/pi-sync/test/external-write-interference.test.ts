import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, vi } from "vitest";
import { mergeSync } from "../src/engine/merge/merged-sync.js";
import { readMergeJournal } from "../src/engine/recovery/merge-journal.js";
import { decodeSnapshot } from "../src/engine/snapshot/snapshot-codec.js";
import {
  applySnapshotTransaction,
  recoverPendingSnapshotTransactions,
} from "../src/engine/snapshot/snapshot-transaction.js";
import { transactionRoot } from "../src/engine/snapshot/snapshot-transaction-directory.js";
import { fileImage } from "../src/engine/snapshot/snapshot-transaction-plan.js";
import { readStateForConfig } from "../src/engine/state/sync-state-store.js";
import { withTempHome } from "./helpers.js";
import { createMergeFixture, mergeOptions } from "./merged-sync-fixture.js";

const original = "original instructions\n";
const replacement = "remote instructions\n";
const external = "uncooperative editor\n";
const renameRefusal = "test filesystem refused the unconditional rename";

async function withExternalEdit(target: string, timing: "before check" | "at rename", run: () => Promise<void>) {
  const open = fs.open.bind(fs);
  const rename = fs.rename.bind(fs);
  const attempts: string[][] = [];
  const staging = vi.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
    const handle = await open(file, flags, mode);
    if (
      timing === "before check" &&
      typeof file === "string" &&
      path.dirname(file) === path.dirname(target) &&
      file.endsWith(".apply")
    ) {
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        await fs.writeFile(target, external);
      };
    }
    return handle;
  });
  const install = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to !== target) return rename(from, to);
    if (timing === "at rename") await fs.writeFile(target, external);
    attempts.push([await fs.readFile(from, "utf8"), await fs.readFile(target, "utf8")]);
    // A real rename has no expected-version argument. Stop in the test filesystem,
    // not in Pi Sync: a successful rename here could silently overwrite the edit.
    throw new Error(renameRefusal);
  });
  try {
    await run();
    assert.deepEqual(attempts, timing === "before check" ? [] : [[replacement, external]]);
    assert.equal(await fs.readFile(target, "utf8"), external);
  } finally {
    install.mockRestore();
    staging.mockRestore();
  }
}

for (const timing of ["before check", "at rename"] as const) {
  const scenario =
    timing === "before check" ? "detects an external edit before rename" : "cannot fence an external edit at rename";

  test(`published merge ${scenario}; interrupted apply retains evidence`, () =>
    withTempHome(async (root) => {
      const f = await createMergeFixture(root);
      const target = path.join(root, "AGENTS.md");
      await fs.writeFile(path.join(root, "settings.json"), '{"theme":"local"}\n');
      await f.remoteEdit("AGENTS.md", replacement);
      const state = await readStateForConfig(f.config);
      const sync = () => mergeSync(f.ctx, mergeOptions, () => f.backend);
      const publish = vi.spyOn(f.backend, "publishSnapshot");
      try {
        await withExternalEdit(target, timing, () =>
          assert.rejects(
            sync(),
            timing === "before check" ? /changed at the apply boundary/ : { message: renameRefusal },
          ),
        );
        const journal = await readMergeJournal(f.config);
        assert.ok(journal?.committedHead);
        assert.deepEqual(journal.committedHead, await f.backend.readHead());
        await assert.rejects(sync(), /Local content changed during merged transfer/);
        assert.equal(publish.mock.calls.length, 1);
        assert.deepEqual(await readStateForConfig(f.config), state);
        assert.deepEqual(await readMergeJournal(f.config), journal);
        const backup = await decodeSnapshot(await fs.readFile(journal.backup));
        assert.deepEqual(backup.files, journal.before.files);
        assert.equal(await fs.readFile(target, "utf8"), external);
      } finally {
        publish.mockRestore();
      }
    }));

  test(`snapshot transaction ${scenario}; rollback preserves unknown bytes and evidence`, () =>
    withTempHome(async (root) => {
      await fs.mkdir(root, { recursive: true });
      const target = path.join(root, "AGENTS.md");
      await fs.writeFile(target, original);
      const options = {
        scope: "agent-directory" as const,
        expectedPreimages: new Map([[target, fileImage(Buffer.from(original))]]),
      };
      const plan = { writes: [{ target, content: Buffer.from(replacement) }], deletes: [] };
      await withExternalEdit(target, timing, () =>
        assert.rejects(applySnapshotTransaction(plan, options), (error: unknown) => {
          assert.ok(error instanceof AggregateError);
          assert.match(error.message, /Transaction and backup retained/);
          if (timing === "before check") assert.match(error.errors[0].message, /unrecognized or newer bytes/);
          else assert.equal(error.errors[0].message, renameRefusal);
          assert.match(error.errors[1].message, /unrecognized or newer bytes/);
          return true;
        }),
      );
      const [id, ...others] = await fs.readdir(transactionRoot());
      assert.ok(id);
      assert.deepEqual(others, []);
      const directory = path.join(transactionRoot(), id);
      const journal = path.join(directory, "journal.json");
      const evidence = await fs.readFile(journal);
      await assert.rejects(recoverPendingSnapshotTransactions(options), /unrecognized or newer bytes/);
      assert.deepEqual(await fs.readFile(journal), evidence);
      assert.equal(await fs.readFile(path.join(directory, "before", "0"), "utf8"), original);
      assert.equal(await fs.readFile(target, "utf8"), external);
    }));
}
