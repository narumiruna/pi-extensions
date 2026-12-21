import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { executeCommand } from "../src/commands/command-execution.js";
import { type PublishSnapshotResult, SyncBackendConflictError } from "../src/engine/backends/sync-backend.js";
import { readMergeJournal } from "../src/engine/recovery/merge-journal.js";
import { syncConfigReviewFingerprint } from "../src/engine/settings/config.js";
import { readLock, withLock } from "../src/engine/state/lock.js";
import { lockPath, readStateForConfig, statePathForConfig } from "../src/engine/state/sync-state-store.js";
import { push, rollback, syncBoth } from "../src/engine/sync/sync-mutations.js";
import { createSyncLoaders } from "../src/sync/sync-loaders.js";
import { showSyncManager } from "../src/ui/manager-ui.js";
import { withTempHome } from "./helpers.js";
import { startupSyncOptions } from "./merge-options.js";
import { createMergeFixture, mergeOptions } from "./merged-sync-fixture.js";

type Fixture = Awaited<ReturnType<typeof createMergeFixture>>;
const pending = /Remote publication not verified.*\/sync sync/u;

// Count calls from the engine, not the eventual completion of an already dispatched request.
function intercept(
  f: Fixture,
  dispatch: (accept: () => Promise<PublishSnapshotResult>) => Promise<PublishSnapshotResult>,
) {
  const receipt = `${statePathForConfig(f.config)}.publication.json`;
  const accept = f.backend.publishSnapshot.bind(f.backend);
  const publish = vi.spyOn(f.backend, "publishSnapshot").mockImplementationOnce(async (image, expected, options) => {
    assert.ok(options?.prepareCommit && options.onCommit);
    await options.prepareCommit();
    assert.equal(JSON.parse(await fs.readFile(receipt, "utf8")).snapshotId, image.id);
    await options.validatePublication?.();
    options.signal?.throwIfAborted();
    options.onCommit();
    return dispatch(() => accept(image, expected));
  });
  return { publish, receipt, factory: () => f.backend };
}

async function interruptMerge(agentDir: string) {
  const f = await createMergeFixture(agentDir);
  await fs.writeFile(path.join(agentDir, "AGENTS.md"), "local edit\n");
  const { head } = await f.remoteEdit("settings.json", '{"theme":"remote"}\n');
  const baseline = await readStateForConfig(f.config);
  const controller = new AbortController();
  let deliver: (() => Promise<PublishSnapshotResult>) | undefined;
  const request = intercept(f, async (accept) => {
    deliver = accept;
    controller.abort(new DOMException("Lost publication response", "TimeoutError"));
    throw controller.signal.reason;
  });
  await assert.rejects(
    withLock("sync", () => syncBoth(f.ctx, { ...mergeOptions, signal: controller.signal }, request.factory)),
    /journal and backup retained.*Lost publication response/u,
  );
  assert.ok(deliver);
  const journal = await readMergeJournal(f.config);
  assert.ok(journal);
  assert.deepEqual(journal.expectedHead, head);
  assert.equal(journal.committedHead, undefined);
  const evidence = await fs.readFile(request.receipt);
  const backup = await fs.readFile(journal.backup);
  const assertPending = async () => {
    assert.deepEqual(await fs.readFile(request.receipt), evidence);
    assert.deepEqual(await readMergeJournal(f.config), journal);
    assert.deepEqual(await fs.readFile(journal.backup), backup);
    assert.deepEqual(await readStateForConfig(f.config), baseline);
    assert.equal(request.publish.mock.calls.length, 1);
  };
  return { ...f, ...request, journal, baseline, deliver, assertPending };
}

for (const change of [
  "different content under the same ID",
  "head advanced during verification",
  "reused previous revision",
] as const) {
  test(`manual verification preserves evidence for ${change}`, async () =>
    withTempHome(async (agentDir) => {
      const f = await interruptMerge(agentDir);
      const { head } = await f.deliver();
      if (change === "reused previous revision") {
        vi.spyOn(f.backend, "readHead").mockResolvedValue({ ...head, revision: f.journal.expectedHead.revision });
      } else if (change === "different content under the same ID") {
        vi.spyOn(f.backend, "readSnapshot").mockResolvedValueOnce({ ...f.journal.upload, files: f.base.files });
      } else {
        vi.spyOn(f.backend, "readHead")
          .mockResolvedValueOnce(head)
          .mockResolvedValueOnce({ ...head, revision: "newer" });
      }
      await assert.rejects(syncBoth(f.ctx, mergeOptions, f.factory), pending);
      await f.assertPending();
      assert.equal(await fs.readFile(path.join(agentDir, "settings.json"), "utf8"), '{"theme":"original"}\n');
    }));
}

for (const peerVerified of [false, true]) {
  test(`manager checks publication before selection review without allowing ordinary Sync (peer verified=${peerVerified})`, () =>
    withTempHome(async (root) => {
      const f = await interruptMerge(root);
      await f.deliver();
      const attention = {
        decision: {
          setupName: f.config.setupName,
          configIdentity: syncConfigReviewFingerprint(f.config),
          localInclude: f.config.include,
          remoteInclude: ["settings.json"],
        },
        origin: "sync" as const,
        offered: true,
      };
      const screens: string[][] = [];
      const { ctx, notifications } = createMockContext({
        mode: "rpc",
        select: async (_title: string, choices: string[]) => {
          screens.push(choices);
          if (screens.length !== 1) return undefined;
          if (peerVerified) await syncBoth(f.ctx, mergeOptions, f.factory);
          return "Sync now";
        },
      });
      let attempts = 0;
      const loaders = createSyncLoaders({
        loadSyncOperations: async () => ({
          ...(await import("../src/sync/sync-operations.js")),
          syncBoth: async (owned, options) => {
            attempts++;
            return syncBoth(owned, options, f.factory);
          },
        }),
      });
      await showSyncManager(
        ctx,
        (route, signal, commit, target, dialog, retry, intent) =>
          executeCommand(route, ctx, signal, loaders, commit, target, dialog, retry, intent),
        undefined,
        { getAttention: () => attention, onSelectionResolved: () => assert.fail("Selection still needs review.") },
      );
      assert.equal(screens[0]?.[0], "Sync now");
      assert.equal(attempts, 1);
      assert.equal(screens[1]?.[0], "Review synced content (recommended)");
      assert.ok(!screens[1]?.includes("Sync now"));
      assert.equal(await readMergeJournal(f.config), undefined);
      assert.equal(f.publish.mock.calls.length, 1);
      if (peerVerified) assert.match(notifications.at(-1)?.message ?? "", /Publication evidence changed/);
    }));
}

test("a verified late merge cannot replace a newer local edit or discard its journal", async () =>
  withTempHome(async (agentDir) => {
    const f = await interruptMerge(agentDir);
    const { head } = await f.deliver();
    const target = path.join(agentDir, "settings.json");
    await fs.writeFile(target, '{"theme":"newer"}\n');
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(syncBoth(f.ctx, mergeOptions, f.factory), /Local content changed.*journal retained/u);
      assert.deepEqual(await readMergeJournal(f.config), { ...f.journal, committedHead: head });
      await fs.access(f.journal.backup);
      assert.deepEqual(await readStateForConfig(f.config), f.baseline);
      assert.equal(await fs.readFile(target, "utf8"), '{"theme":"newer"}\n');
    }
    assert.equal(f.publish.mock.calls.length, 1);
  }));

test("a committed upload-only merge interrupted before baseline acceptance recovers exactly once", async () =>
  withTempHome(async (agentDir) => {
    const f = await createMergeFixture(agentDir);
    await fs.writeFile(path.join(agentDir, "AGENTS.md"), "upload only\n");
    const controller = new AbortController();
    const { publish, factory, receipt } = intercept(f, async (accept) => {
      const result = await accept();
      controller.abort(new Error("Interrupted after commit"));
      return result;
    });
    await assert.rejects(
      syncBoth(f.ctx, { ...mergeOptions, signal: controller.signal }, factory),
      /Interrupted after commit/u,
    );
    const head = await f.backend.readHead();
    assert.ok(head);
    assert.notEqual(head.snapshotId, f.baseHead.snapshotId);
    assert.deepEqual((await readMergeJournal(f.config))?.committedHead, head);
    await assert.rejects(fs.access(receipt), { code: "ENOENT" });
    assert.equal((await readStateForConfig(f.config)).lastAppliedSnapshot, f.baseHead.snapshotId);
    const { ctx } = createMockContext({ hasUI: true });
    assert.equal(await syncBoth(ctx, mergeOptions, factory), "applied");
    assert.equal(await readMergeJournal(f.config), undefined);
    assert.equal((await readStateForConfig(f.config)).lastAppliedSnapshot, head.snapshotId);
    await syncBoth(ctx, mergeOptions, factory);
    assert.deepEqual(await f.backend.readHead(), head);
    assert.equal(publish.mock.calls.length, 1);
  }));

for (const operation of ["push", "rollback"] as const) {
  test(`${operation} with a lost response verifies the publication without an implicit second transfer`, async () =>
    withTempHome(async (agentDir) => {
      const f = await createMergeFixture(agentDir);
      await fs.writeFile(path.join(agentDir, "AGENTS.md"), "changed\n");
      if (operation === "rollback") await push(f.ctx, mergeOptions, undefined, () => f.backend);
      const before = await readStateForConfig(f.config);
      const previous = await f.backend.readHead();
      const { publish, receipt, factory } = intercept(f, (accept) => accept());
      f.backend.failNextPublicationAfterCommit = true;
      await assert.rejects(
        operation === "push"
          ? push(f.ctx, mergeOptions, undefined, factory)
          : rollback(f.ctx, { ...mergeOptions, args: [f.baseHead.snapshotId] }, factory),
        /committed, but verification failed/u,
      );
      const active = await f.backend.readHead();
      assert.ok(active);
      assert.notEqual(active.snapshotId, before.lastAppliedSnapshot);
      const evidence = await fs.readFile(receipt);
      assert.equal(await readMergeJournal(f.config), undefined);
      // Even a successful dispatch can still be followed by a stale read of the previous head.
      assert.equal(previous?.snapshotId, before.lastAppliedSnapshot);
      vi.spyOn(f.backend, "readHead").mockResolvedValueOnce(previous);
      await assert.rejects(syncBoth(f.ctx, mergeOptions, factory), pending);
      await assert.rejects(syncBoth(f.ctx, await startupSyncOptions(), factory), pending);
      assert.deepEqual(await fs.readFile(receipt), evidence);
      assert.deepEqual(await readStateForConfig(f.config), before);
      assert.equal(await syncBoth(f.ctx, mergeOptions, factory), "applied");
      assert.match(f.notifications.at(-1)?.message ?? "", /Verified the interrupted publication.*No new transfer/u);
      await assert.rejects(fs.access(receipt), { code: "ENOENT" });
      assert.deepEqual(await readStateForConfig(f.config), before);
      await syncBoth(f.ctx, mergeOptions, factory);
      assert.equal((await readStateForConfig(f.config)).lastAppliedSnapshot, active.snapshotId);
      assert.equal(publish.mock.calls.length, 1);
    }));
}

test("a receipt write failure stops publication before dispatch", async () =>
  withTempHome(async (root) => {
    const f = await createMergeFixture(root);
    await fs.writeFile(path.join(root, "AGENTS.md"), "edited\n");
    const { receipt, factory } = intercept(f, async () => assert.fail("dispatched"));
    const rename = fs.rename;
    const fail = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === receipt) throw new Error("cannot store publication evidence");
      await rename(from, to);
    });
    try {
      await assert.rejects(push(f.ctx, mergeOptions, undefined, factory), /cannot store publication evidence/);
    } finally {
      fail.mockRestore();
    }
    assert.deepEqual(await f.backend.readHead(), f.baseHead);
    await assert.rejects(fs.access(receipt), { code: "ENOENT" });
  }));

test("unreadable publication evidence blocks even Force and is not replaced", async () =>
  withTempHome(async (root) => {
    const f = await createMergeFixture(root);
    const receipt = `${statePathForConfig(f.config)}.publication.json`;
    await fs.writeFile(receipt, "{incomplete");
    const publish = vi.spyOn(f.backend, "publishSnapshot");
    await assert.rejects(
      push(f.ctx, { ...mergeOptions, force: true }, undefined, () => f.backend),
      /private publication receipt/,
    );
    await assert.rejects(
      syncBoth(f.ctx, mergeOptions, () => f.backend),
      /private publication receipt/,
    );
    assert.equal(publish.mock.calls.length, 0);
    assert.equal(await fs.readFile(receipt, "utf8"), "{incomplete");
  }));

test("cancellation after preparation but before dispatch removes the receipt", async () =>
  withTempHome(async (agentDir) => {
    const f = await createMergeFixture(agentDir);
    await fs.writeFile(path.join(agentDir, "AGENTS.md"), "changed\n");
    const controller = new AbortController();
    const receipt = `${statePathForConfig(f.config)}.publication.json`;
    vi.spyOn(f.backend, "publishSnapshot").mockImplementationOnce(async (_image, _expected, options) => {
      assert.ok(options?.prepareCommit && options.signal);
      await options.prepareCommit();
      await fs.access(receipt);
      controller.abort(new DOMException("Deadline before dispatch", "TimeoutError"));
      options.signal.throwIfAborted();
      assert.fail("The backend must not dispatch");
    });
    await assert.rejects(
      push(f.ctx, { ...mergeOptions, signal: controller.signal }, undefined, () => f.backend),
      /Deadline before dispatch/u,
    );
    await assert.rejects(fs.access(receipt), { code: "ENOENT" });
    assert.deepEqual(await f.backend.readHead(), f.baseHead);
  }));

for (const ambiguous of [false, true]) {
  test(`a ${ambiguous ? "possibly active" : "definitively rejected"} conditional publication ${ambiguous ? "retains" : "clears"} its receipt`, async () =>
    withTempHome(async (agentDir) => {
      const f = await createMergeFixture(agentDir);
      await fs.writeFile(path.join(agentDir, "AGENTS.md"), "changed\n");
      const { publish, receipt, factory } = intercept(f, async () => {
        throw new SyncBackendConflictError("conditional conflict", {
          phase: ambiguous ? "after-commit" : "before-commit",
          candidateMayHaveBeenActive: ambiguous,
        });
      });
      await assert.rejects(push(f.ctx, mergeOptions, undefined, factory), /conditional conflict/u);
      assert.deepEqual(await f.backend.readHead(), f.baseHead);
      if (ambiguous) {
        await fs.access(receipt);
        await assert.rejects(push(f.ctx, { ...mergeOptions, force: true }, undefined, factory), pending);
        assert.equal(publish.mock.calls.length, 1);
      } else {
        await assert.rejects(fs.access(receipt), { code: "ENOENT" });
        assert.equal(await push(f.ctx, mergeOptions, undefined, factory), "applied");
      }
    }));
}

test("restart reclaims a dead owner's lock, not its pending publication; only manual Sync can finish the late merge", async () =>
  withTempHome(async (agentDir) => {
    const f = await interruptMerge(agentDir);
    // Recreate the dead publisher's on-disk lock and expired guard, alongside its real recovery files.
    const lock = {
      version: 2,
      id: "dead-owner",
      pid: 2_147_483_647,
      command: "sync",
      startedAt: new Date().toISOString(),
    };
    await fs.writeFile(lockPath(), JSON.stringify(lock), { flag: "wx" });
    const guard = `${lockPath()}.guard`;
    await fs.mkdir(guard);
    await fs.utimes(guard, new Date(0), new Date(0));
    vi.resetModules();
    const { installEngineFixtureHost } = await import("./engine-host.js");
    installEngineFixtureHost();
    const engine = await import("../src/engine/sync/sync-mutations.js");
    const { withLock: acquire } = await import("../src/engine/state/lock.js");
    const { ctx } = createMockContext({ hasUI: true });
    const verify = () => acquire("sync", () => engine.syncBoth(ctx, mergeOptions, f.factory));
    await assert.rejects(verify(), pending);
    assert.equal(await readLock(), undefined);
    await assert.rejects(fs.access(guard), { code: "ENOENT" });
    await f.assertPending();
    const force = { ...mergeOptions, force: true };
    await assert.rejects(
      acquire("push", () => engine.push(ctx, force, undefined, f.factory)),
      pending,
    );
    await assert.rejects(
      acquire("pull", () => engine.pull(ctx, force, f.factory)),
      pending,
    );
    await assert.rejects(
      acquire("rollback", () => engine.rollback(ctx, { ...force, args: [f.base.id] }, f.factory)),
      pending,
    );
    const auto = await startupSyncOptions();
    await assert.rejects(
      acquire("sync", () => engine.syncBoth(ctx, auto, f.factory)),
      pending,
    );
    assert.deepEqual(await f.backend.readHead(), f.journal.expectedHead);
    await f.assertPending();
    const { head } = await f.deliver();
    await assert.rejects(
      acquire("sync", () => engine.syncBoth(ctx, auto, f.factory)),
      pending,
    );
    await f.assertPending();
    assert.equal(await verify(), "applied");
    await assert.rejects(fs.access(f.receipt), { code: "ENOENT" });
    assert.equal(await readMergeJournal(f.config), undefined);
    const state = await readStateForConfig(f.config);
    assert.equal(state.lastAppliedSnapshot, head.snapshotId);
    assert.equal(state.lastRemoteRevision, head.revision);
    assert.equal(await fs.readFile(path.join(agentDir, "settings.json"), "utf8"), '{"theme":"remote"}\n');
    assert.equal(await fs.readFile(path.join(agentDir, "AGENTS.md"), "utf8"), "local edit\n");
    await verify();
    assert.deepEqual(await f.backend.readHead(), head);
    assert.equal(f.publish.mock.calls.length, 1);
  }));
