import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { configureEngineHost, type EngineContext, engineHost } from "../src/engine/host.js";
import { mergeJournalIdentity, readMergeJournal, writeMergeJournal } from "../src/engine/recovery/merge-journal.js";
import { hasPendingPublication } from "../src/engine/recovery/publication-recovery.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { pendingTransactionEntries } from "../src/engine/snapshot/snapshot-transaction-directory.js";
import { captureStartupReviewLock, withLock } from "../src/engine/state/lock.js";
import { stateDir } from "../src/engine/state/state-directory.js";
import {
  lockPath,
  readStateForConfig,
  syncStateFingerprint,
  writeStateForConfig,
} from "../src/engine/state/sync-state-store.js";
import { showConflicts } from "../src/engine/sync/conflict-review.js";
import { pull, push, rollback, syncBoth } from "../src/engine/sync/sync-mutations.js";
import { withManualTransferLock } from "../src/engine/sync/transfer-lock.js";
import { formatReview } from "../src/ui/transfer-review.js";
import { registerFixtureCleanup, withTempHome } from "./helpers.js";
import { createMergeFixture, mergeOptions } from "./merged-sync-fixture.js";
import { fixture as partialFixture, publish } from "./partial-sync-fixture.js";

type Fixture = Awaited<ReturnType<typeof createMergeFixture>>;

async function assertUnlocked() {
  assert.equal(captureStartupReviewLock(), undefined);
  for (const file of [lockPath(), `${lockPath()}.guard`]) await assert.rejects(fs.lstat(file), { code: "ENOENT" });
}

function installReview(confirm: (title: string) => Promise<boolean>) {
  const host = engineHost();
  configureEngineHost({ ...host, review: (_ctx, request) => confirm(formatReview(request).title) });
  registerFixtureCleanup(async () => configureEngineHost(host));
}

async function backupNames() {
  try {
    return (await fs.readdir(path.join(stateDir(), "backups"))).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

// Take a new expected image only inside the peer lock. The reviewing operation
// must leave both the original inputs and any intervening peer writes intact.
async function reviewProbe(root: string, { backend, config }: Pick<Fixture, "backend" | "config">) {
  const publication = vi.spyOn(backend, "publishSnapshot");
  registerFixtureCleanup(async () => {
    publication.mockRestore();
  });
  const backups = await backupNames();
  const onCommit = vi.fn();
  const titles: string[] = [];
  const image = async () => ({
    head: await backend.readHead(),
    publications: publication.mock.calls.length,
    state: await readStateForConfig(config),
    journal: await readMergeJournal(config),
    setup: await fs.readFile(localConfigPath(), "utf8"),
    instructions: await fs.readFile(path.join(root, "AGENTS.md"), "utf8"),
    settings: await fs.readFile(path.join(root, "settings.json"), "utf8"),
  });
  let expected = await image();
  async function untouched() {
    await assertUnlocked();
    assert.equal(onCommit.mock.calls.length, 0);
    assert.deepEqual(await image(), expected);
    assert.equal(await hasPendingPublication(config), false);
    assert.deepEqual(await pendingTransactionEntries(), []);
    assert.deepEqual(await backupNames(), backups);
  }
  async function peer<T>(title: string, action: () => Promise<T>) {
    await untouched();
    return withLock("peer", async () => {
      assert.ok(captureStartupReviewLock()?.());
      titles.push(title);
      const result = await action();
      expected = await image();
      return result;
    });
  }
  return { peer, titles, untouched, options: { ...mergeOptions, yes: false, onCommit } };
}

async function addJournal(f: Fixture) {
  const head = await f.backend.readHead();
  assert.ok(head);
  const after = await f.backend.readSnapshot(head.snapshotRef);
  await writeMergeJournal(f.config, {
    version: 1,
    identity: mergeJournalIdentity(f.config, f.backend.identity),
    before: f.base,
    after,
    upload: after,
    expectedHead: head,
    committedHead: head,
    applyOnly: true,
    backup: "peer-backup",
    stateIdentity: syncStateFingerprint(await readStateForConfig(f.config)),
  });
}

for (const command of ["pull", "sync", "rollback"] as const) {
  for (const change of [
    "cancel",
    "baseline",
    "local",
    "remote",
    "remote revision only",
    "settings",
    "session protection",
    "session root",
    "journal",
  ] as const) {
    test(`${command} releases the lease during review: ${change}`, () =>
      withTempHome(async (root) => {
        const sessions = change === "session protection" || change === "session root";
        const f = await createMergeFixture(root, undefined, sessions);
        const ctx = f.ctx as EngineContext;
        await f.remoteEdit("AGENTS.md", "incoming instructions\n");
        if (command !== "pull") await fs.writeFile(path.join(root, "settings.json"), '{"theme":"local"}\n');
        const probe = await reviewProbe(root, f);
        let sessionRoot = path.join(root, "sessions");
        let protectedFiles: string[] = [];
        ctx.sessionManager.getSessionDir = () => sessionRoot;
        ctx.protectedSessionFiles = [];
        ctx.currentSessionFiles = async () => protectedFiles;
        installReview((title) =>
          probe.peer(title, async () => {
            switch (change) {
              case "cancel":
                return false;
              case "baseline": {
                const state = await readStateForConfig(f.config);
                await writeStateForConfig(f.config, { ...state, lastRemoteRevision: "peer-revision" });
                break;
              }
              case "local":
                await fs.writeFile(path.join(root, "AGENTS.md"), "newer local instructions\n");
                break;
              case "remote":
                await f.remoteEdit("AGENTS.md", "newer remote instructions\n");
                break;
              case "remote revision only": {
                const head = await f.backend.readHead();
                assert.ok(head);
                const snapshot = await f.backend.readSnapshot(head.snapshotRef);
                await f.backend.publishSnapshot(snapshot, { kind: "revision", revision: head.revision });
                break;
              }
              case "settings": {
                const settings = JSON.parse(await fs.readFile(localConfigPath(), "utf8"));
                settings.syncSetups.home.sync.include.push("APPEND_SYSTEM.md");
                await fs.writeFile(localConfigPath(), JSON.stringify(settings));
                break;
              }
              case "session protection":
                protectedFiles = [path.join(sessionRoot, "project/unchanged.jsonl")];
                break;
              case "session root":
                sessionRoot = path.join(root, "other-sessions");
                break;
              case "journal":
                await addJournal(f);
                break;
            }
            return true;
          }),
        );
        const options = { ...probe.options, args: command === "rollback" ? [f.baseHead.snapshotRef] : [] };
        const operation = withManualTransferLock(ctx, command, options, async (signal) => {
          assert.ok(captureStartupReviewLock()?.());
          const run = { pull, sync: syncBoth, rollback }[command];
          return run(ctx, { ...options, signal }, () => f.backend);
        });
        if (change === "cancel") assert.equal(await operation, command === "rollback" ? undefined : "cancelled");
        else await assert.rejects(operation, /changed during (?:pull |rollback )?review/i);
        assert.equal(probe.titles.length, 1);
        await probe.untouched();
      }));
  }
}

test("declining a review while a peer is writing does not contend for the peer's lease", () =>
  withTempHome(async (root) => {
    const f = await createMergeFixture(root);
    await f.remoteEdit("AGENTS.md", "incoming\n");
    const probe = await reviewProbe(root, f);
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let writer: Promise<void> | undefined;
    installReview(async () => {
      await assertUnlocked();
      writer = withLock("push", async () => {
        ready.resolve();
        await release.promise;
        assert.ok(captureStartupReviewLock()?.());
      });
      await ready.promise;
      return false;
    });
    try {
      assert.equal(
        await withManualTransferLock(f.ctx, "pull", probe.options, (signal) =>
          pull(f.ctx, { ...probe.options, signal }, () => f.backend),
        ),
        "cancelled",
      );
      assert.ok(writer);
    } finally {
      release.resolve();
      await writer;
    }
    await probe.untouched();
  }));

test("approved mixed Sync publishes under a fresh lease, never the pre-review lease", () =>
  withTempHome(async (root) => {
    const f = await createMergeFixture(root);
    const ctx = f.ctx as EngineContext;
    await f.remoteEdit("AGENTS.md", "incoming instructions\n");
    await fs.writeFile(path.join(root, "settings.json"), '{"theme":"local"}\n');
    const probe = await reviewProbe(root, f);
    installReview((title) => probe.peer(title, async () => true));
    const { options } = probe;
    const result = await withManualTransferLock(ctx, "sync", options, (signal) => {
      const original = captureStartupReviewLock();
      assert.ok(original?.());
      options.onCommit.mockImplementation(() => {
        assert.equal(original?.(), false);
        assert.ok(captureStartupReviewLock()?.());
      });
      return syncBoth(ctx, { ...options, signal }, () => f.backend);
    });
    assert.equal(result, "applied");
    assert.deepEqual(probe.titles, ["Apply local and remote changes?"]);
    assert.equal(options.onCommit.mock.calls.length, 1);
    assert.equal(await fs.readFile(path.join(root, "AGENTS.md"), "utf8"), "incoming instructions\n");
    assert.equal((await readStateForConfig(f.config)).lastAppliedSnapshot, (await f.backend.readHead())?.snapshotId);
    assert.equal(await readMergeJournal(f.config), undefined);
    await assertUnlocked();
  }));

for (const secondary of ["field migration", "refreshed force", "stale refreshed force"] as const) {
  test(`forced Push releases both leases without publishing on cancellation or stale approval: ${secondary}`, () =>
    withTempHome(async (root) => {
      const f = await createMergeFixture(root);
      const ctx = f.ctx as EngineContext;
      if (secondary === "field migration") {
        const settings = JSON.parse(await fs.readFile(localConfigPath(), "utf8"));
        settings.version = 4;
        settings.syncSetups.home.sync.localFields = ["theme"];
        await fs.writeFile(localConfigPath(), JSON.stringify(settings));
      }
      await fs.writeFile(path.join(root, "AGENTS.md"), "local instructions\n");
      const probe = await reviewProbe(root, f);
      installReview((title) =>
        probe.peer(title, async () => {
          if (probe.titles.length === 1) {
            if (secondary !== "field migration") await f.remoteEdit("AGENTS.md", "peer instructions\n");
            return true;
          }
          if (secondary !== "stale refreshed force") return false;
          await fs.writeFile(path.join(root, "AGENTS.md"), "unreviewed local edit\n");
          return true;
        }),
      );
      const options = { ...probe.options, force: true };
      const operation = withManualTransferLock(ctx, "push", options, (signal) =>
        push(ctx, { ...options, signal }, undefined, () => f.backend),
      );
      if (secondary === "stale refreshed force")
        await assert.rejects(operation, /Local content changed during push review/);
      else assert.equal(await operation, "cancelled");
      assert.deepEqual(
        probe.titles,
        secondary === "field migration"
          ? ["Migrate portable settings policy?", "Push pi settings?"]
          : ["Push pi settings?", "Remote changed during review. Push the refreshed plan?"],
      );
      await probe.untouched();
    }));
}

test("conflict selection, private preview, resolution and final cancellation all allow a peer", () =>
  withTempHome(async (root) => {
    const f = await partialFixture(root);
    const ctx = f.context.ctx as ExtensionContext;
    await fs.writeFile(path.join(root, "AGENTS.md"), "LOCAL\nb\nc\n");
    await publish(f, { "AGENTS.md": "REMOTE\nb\nc\n" });
    await syncBoth(ctx, mergeOptions, () => f.backend);
    const probe = await reviewProbe(root, f);
    ctx.ui.select = (title, items) =>
      probe.peer(title, async () => (items.includes("Use remote group") ? "Use remote group" : items[0]));
    installReview((title) => probe.peer(title, async () => title === "Review private conflict versions"));
    const { options } = probe;
    await withManualTransferLock(ctx, "conflicts", options, (signal) =>
      showConflicts(ctx, { ...options, signal }, () => f.backend),
    );
    assert.deepEqual(probe.titles, [
      "Review unresolved dependency group",
      "Review private conflict versions",
      "Resolve the entire reviewed group",
      "Update 1 local file?",
    ]);
    await probe.untouched();
  }));
