import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, vi } from "vitest";
import { SyncBackendConflictError } from "../src/engine/backends/sync-backend.js";
import { configureEngineHost, engineHost } from "../src/engine/host.js";
import { mergeJournalIdentity, readMergeJournal, writeMergeJournal } from "../src/engine/recovery/merge-journal.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { readStateForConfig, syncStateFingerprint } from "../src/engine/state/sync-state-store.js";
import { AutomaticStop } from "../src/engine/sync/automatic-policy.js";
import { conflictDirectory } from "../src/engine/sync/conflict-artifacts.js";
import { SyncPeerError } from "../src/engine/sync/sync-errors.js";
import { syncBoth } from "../src/engine/sync/sync-mutations.js";
import { withTransfer } from "../src/sync/sync-operations.js";
import { withTempHome } from "./helpers.js";
import { startupSyncOptions } from "./merge-options.js";
import { createMergeFixture, mergeOptions } from "./merged-sync-fixture.js";
import { fixture, options, publish } from "./partial-sync-fixture.js";

async function prepare(root: string, apply: boolean, publish: boolean) {
  const f = await createMergeFixture(root);
  const settings = JSON.parse(await fs.readFile(localConfigPath(), "utf8"));
  settings.syncSetups.home.sync.automaticTransfer = true;
  await fs.writeFile(localConfigPath(), JSON.stringify(settings));
  if (apply) await f.remoteEdit("AGENTS.md", "remote\n");
  if (publish) await fs.writeFile(path.join(root, "settings.json"), '{"local":true}\n');
  const head = await f.backend.readHead();
  const state = await readStateForConfig(f.config);
  const commits = vi.fn();
  const publication = vi.spyOn(f.backend, "publishSnapshot");
  const run = async (auto: boolean, signal?: AbortSignal) =>
    syncBoth(
      f.ctx,
      { ...(auto ? await startupSyncOptions() : mergeOptions), onCommit: commits, signal },
      () => f.backend,
    );
  async function untouched() {
    assert.equal(commits.mock.calls.length, 0);
    assert.equal(publication.mock.calls.length, 0);
    assert.deepEqual(await f.backend.readHead(), head);
    assert.deepEqual(await readStateForConfig(f.config), state);
    assert.equal(await readMergeJournal(f.config), undefined);
    assert.equal(await fs.readFile(path.join(root, "AGENTS.md"), "utf8"), "original instructions\n");
    await assert.rejects(fs.access(conflictDirectory(f.config)), { code: "ENOENT" });
    for (const name of ["backups", "transactions"])
      await assert.rejects(fs.access(path.join(root, "pi-sync", name)), { code: "ENOENT" });
  }
  return { ...f, run, untouched, publication, commits, state };
}

for (const auto of [false, true])
  for (const apply of [false, true])
    for (const publish of [false, true])
      for (const peer of [false, true])
        test(`fresh merge preflight: auto=${auto} apply=${apply} publish=${publish} peer=${peer}`, () =>
          withTempHome(async (root) => {
            const f = await prepare(root, apply, publish);
            const probe = vi.fn(async () => peer);
            configureEngineHost({ ...engineHost(), hasOtherProcess: probe });
            assert.equal(await f.run(auto), "applied");
            assert.equal(f.publication.mock.calls.length, Number(publish));
            assert.equal(
              await fs.readFile(path.join(root, "AGENTS.md"), "utf8"),
              apply ? "remote\n" : "original instructions\n",
            );
            assert.equal(
              (await readStateForConfig(f.config)).lastAppliedSnapshot,
              (await f.backend.readHead())?.snapshotId,
            );
            if (apply) assert.ok(probe.mock.calls.length >= 2);
            else assert.equal(probe.mock.calls.length, 0);
          }));

for (const alreadyOpen of [false, true])
  test(`manual mixed Sync checks for a path conflict ${alreadyOpen ? "before" : "after"} confirmation`, () =>
    withTempHome(async (root) => {
      const f = await prepare(root, true, true);
      let busy = alreadyOpen;
      const review = vi.fn(async () => {
        busy = true;
        return true;
      });
      configureEngineHost({
        ...engineHost(),
        hasOtherProcess: async () => true,
        async checkSessionWrite(targets) {
          assert.deepEqual(targets, [path.join(root, "AGENTS.md")]);
          if (busy) throw new SyncPeerError("preflight");
        },
        review,
      });
      await assert.rejects(
        syncBoth(f.ctx, { ...mergeOptions, yes: false, onCommit: f.commits }, () => f.backend),
        /live Pi session.*retry.*in \/sync/u,
      );
      assert.equal(review.mock.calls.length, alreadyOpen ? 0 : 1);
      await f.untouched();
    }));

test("a blocked partial merge cannot persist withheld groups before preflight", () =>
  withTempHome(async (root) => {
    const f = await fixture(root);
    await fs.writeFile(path.join(root, "AGENTS.md"), "LOCAL\nb\nc\n");
    await publish(f, { "AGENTS.md": "REMOTE\nb\nc\n", "prompts/safe.md": "incoming\n" });
    const head = await f.backend.readHead();
    configureEngineHost({
      ...engineHost(),
      hasOtherProcess: async () => true,
      async checkSessionWrite(targets) {
        assert.ok(targets.includes(path.join(root, "prompts/safe.md")));
        throw new SyncPeerError("preflight");
      },
    });
    await assert.rejects(
      syncBoth(f.context.ctx, options, () => f.backend),
      /live Pi session/,
    );
    assert.deepEqual(await readStateForConfig(f.config), f.state);
    assert.deepEqual(await f.backend.readHead(), head);
    assert.equal(await readMergeJournal(f.config), undefined);
    await assert.rejects(fs.access(conflictDirectory(f.config)), { code: "ENOENT" });
  }));

test("startup mixed Sync defers an actual target conflict before backup, evidence or publication", () =>
  withTempHome(async (root) => {
    const f = await prepare(root, true, true);
    configureEngineHost({
      ...engineHost(),
      hasOtherProcess: async () => true,
      async checkSessionWrite(targets) {
        assert.deepEqual(targets, [path.join(root, "AGENTS.md")]);
        throw new SyncPeerError("preflight");
      },
    });
    await assert.rejects(f.run(true), (error: unknown) => error instanceof AutomaticStop && error.kind === "waiting");
    await f.untouched();
  }));

for (const boundary of ["missing", "unknown", "cancelled"] as const)
  test(`merge presence cannot authorize or defer on ${boundary} preflight`, () =>
    withTempHome(async (root) => {
      const f = await prepare(root, true, true);
      const controller = new AbortController();
      const probe = async () => {
        if (boundary === "unknown") throw new Error("Another Pi process uses this agent directory.");
        controller.abort();
        return true;
      };
      configureEngineHost({ ...engineHost(), hasOtherProcess: boundary === "missing" ? undefined : probe });
      await assert.rejects(f.run(true, controller.signal), (error: unknown) => {
        if (boundary === "cancelled") assert.equal(error, controller.signal.reason);
        else assert.ok(error instanceof AutomaticStop && error.kind === "unverified");
        return true;
      });
      await f.untouched();
    }));

for (const boundary of ["before lock", "after lock"] as const)
  test(`legacy startup retry refuses a recoverable journal inserted ${boundary}`, () =>
    withTempHome(async (root) => {
      const f = await prepare(root, true, false);
      const head = await f.backend.readHead();
      assert.ok(head);
      const after = await f.backend.readSnapshot(head.snapshotRef);
      const journal = {
        version: 1 as const,
        identity: mergeJournalIdentity(f.config, f.backend.identity),
        before: f.base,
        after,
        upload: after,
        expectedHead: head,
        committedHead: head,
        applyOnly: true as const,
        backup: "retained-private-backup",
        stateIdentity: syncStateFingerprint(f.state),
      };
      const options = { ...(await startupSyncOptions()), startupRetry: true };
      if (boundary === "before lock") await writeMergeJournal(f.config, journal);
      let entered = false;
      await assert.rejects(
        withTransfer(f.ctx, "sync", options, async (owned, input) => {
          entered = true;
          if (boundary === "after lock") await writeMergeJournal(f.config, journal);
          return syncBoth(owned, input, () => f.backend);
        }),
        (error: unknown) => error instanceof AutomaticStop && error.kind === "recovery",
      );
      assert.equal(entered, boundary === "after lock");
      assert.deepEqual(await readMergeJournal(f.config), journal);
      assert.deepEqual(await readStateForConfig(f.config), f.state);
      assert.equal(f.publication.mock.calls.length, 0);
      assert.equal(await fs.readFile(path.join(root, "AGENTS.md"), "utf8"), "original instructions\n");
    }));

for (const auto of [false, true])
  test(`a session conflict after a backend conflict cannot defer an earlier attempt (auto=${auto})`, () =>
    withTempHome(async (root) => {
      const f = await prepare(root, true, true);
      const probe = vi.fn(async () => {
        if (f.publication.mock.calls.length > 0) throw new SyncPeerError("preflight");
      });
      configureEngineHost({ ...engineHost(), hasOtherProcess: async () => true, checkSessionWrite: probe });
      f.publication.mockRejectedValueOnce(new SyncBackendConflictError("head advanced"));
      await assert.rejects(f.run(auto), auto ? /Remote changed before commit/ : /live Pi session.*retry/u);
      assert.equal(probe.mock.calls.length, auto ? 2 : 3);
      assert.equal(f.publication.mock.calls.length, 1);
      assert.equal(f.commits.mock.calls.length, 0);
      assert.deepEqual(await readStateForConfig(f.config), f.state);
      assert.equal(await readMergeJournal(f.config), undefined);
      assert.equal((await fs.readdir(path.join(root, "pi-sync", "backups"))).length, 1);
    }));
