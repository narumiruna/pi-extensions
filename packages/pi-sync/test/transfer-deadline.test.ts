import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, vi } from "vitest";
import { mergeSync } from "../src/engine/merge/merged-sync.js";
import { readMergeJournal } from "../src/engine/recovery/merge-journal.js";
import { captureStartupReviewLock, readLock, reviewOutsideLock, withLock } from "../src/engine/state/lock.js";
import { lockPath, readStateForConfig } from "../src/engine/state/sync-state-store.js";
import { withManualTransferLock } from "../src/engine/sync/transfer-lock.js";
import { rollback } from "../src/engine/transfer/sync-rollback.js";
import { withTempHome } from "./helpers.js";
import { createMergeFixture, mergeOptions } from "./merged-sync-fixture.js";

async function timedFixture(
  action: (f: Awaited<ReturnType<typeof createMergeFixture>>, root: string) => Promise<void>,
) {
  await withTempHome(async (root) => {
    const f = await createMergeFixture(root);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      await action(f, root);
    } finally {
      vi.useRealTimers();
    }
  });
}

test("multiple stages share 120 seconds of active time; each review releases ownership and pauses the budget", () =>
  timedFixture(async (f) => {
    const result = withManualTransferLock(f.ctx, "push", mergeOptions, async (signal) => {
      for (const elapsed of [55_000, 60_000]) {
        const owns = captureStartupReviewLock();
        assert.ok(owns?.());
        await vi.advanceTimersByTimeAsync(elapsed);
        assert.equal(signal.aborted, false);
        const approved = await reviewOutsideLock(async () => {
          assert.equal(owns?.(), false);
          assert.equal(await readLock(), undefined);
          await assert.rejects(fs.access(`${lockPath()}.guard`), { code: "ENOENT" });
          await vi.advanceTimersByTimeAsync(600_000);
          await withLock("sync", async () => assert.ok(captureStartupReviewLock()?.()));
          return true;
        });
        assert.equal(approved, true);
        assert.equal(owns?.(), false);
        assert.ok(captureStartupReviewLock()?.());
      }
      await vi.advanceTimersByTimeAsync(4999);
      assert.equal(signal.aborted, false);
      await vi.advanceTimersByTimeAsync(1);
      signal.throwIfAborted();
      assert.fail("a new dispatch must not start");
    });
    await assert.rejects(result, { name: "TimeoutError" });
    assert.match(f.notifications.at(-1)?.message ?? "", /Waiting for safe cleanup/);
    assert.equal(await readLock(), undefined);
  }));

for (const phase of ["release", "reacquisition"] as const) {
  test(`the manual deadline counts lock ${phase} but not the confirmation`, () =>
    timedFixture(async (f) => {
      let asked = false;
      const result = withManualTransferLock(f.ctx, "push", mergeOptions, async (signal) => {
        await vi.advanceTimersByTimeAsync(119_000);
        const rm = fs.rm;
        const writeFile = fs.writeFile;
        const release = vi.spyOn(fs, "rm").mockImplementation(async (...args) => {
          if (phase === "release" && args[0] === lockPath()) await vi.advanceTimersByTimeAsync(1_000);
          return rm(...args);
        });
        const acquire = vi.spyOn(fs, "writeFile").mockImplementation(async (...args) => {
          if (phase === "reacquisition" && args[0] === lockPath()) await vi.advanceTimersByTimeAsync(1_000);
          return writeFile(...args);
        });
        try {
          await reviewOutsideLock(async () => {
            asked = true;
            await vi.advanceTimersByTimeAsync(600_000);
            assert.equal(signal.aborted, false);
            return true;
          });
          assert.fail("Expired approval must not start work.");
        } finally {
          release.mockRestore();
          acquire.mockRestore();
        }
      });
      await assert.rejects(result, { name: "TimeoutError" });
      assert.equal(asked, phase === "reacquisition");
      assert.equal(await readLock(), undefined);
      await assert.rejects(fs.access(`${lockPath()}.guard`), { code: "ENOENT" });
    }));
}

test("cancellation at 30s keeps both lock and guard until the in-flight write drains at 45s", () =>
  timedFixture(async (f) => {
    const owner = new AbortController();
    const events: string[] = [];
    const started = Promise.withResolvers<void>();
    const operation = withManualTransferLock(
      f.ctx,
      "push",
      { ...mergeOptions, signal: owner.signal },
      async (signal) => {
        setTimeout(() => owner.abort(new DOMException("shorter deadline", "TimeoutError")), 30_000);
        signal.addEventListener("abort", () => events.push(`cancel:${performance.now()}`));
        started.resolve();
        await new Promise((resolve) => setTimeout(resolve, 45_000));
        events.push(`drained:${performance.now()}`);
        signal.throwIfAborted();
        assert.fail("cancelled work cannot start another write");
      },
    );
    const settled = assert.rejects(operation, { name: "TimeoutError" });
    await started.promise;
    const id = (await readLock())?.id;
    assert.ok(id);
    for (const elapsed of [30_000, 14_999]) {
      await vi.advanceTimersByTimeAsync(elapsed);
      assert.deepEqual(events, ["cancel:30000"]);
      await assert.rejects(
        withLock("pull", async () => assert.fail("overlap")),
        { code: "ELOCKED" },
      );
      assert.ok((await fs.lstat(`${lockPath()}.guard`)).isDirectory());
      assert.equal((await readLock())?.id, id);
    }
    await vi.advanceTimersByTimeAsync(1);
    await settled;
    await withLock("pull", async () => events.push(`next:${performance.now()}`));
    assert.deepEqual(events, ["cancel:30000", "drained:45000", "next:45000"]);
  }));

test("a deadline after local rollback prevents a new remote dispatch", () =>
  timedFixture(async (f, root) => {
    await fs.writeFile(path.join(root, "AGENTS.md"), "newer\n");
    const before = await readStateForConfig(f.config);
    const publish = vi.spyOn(f.backend, "publishSnapshot");
    const rm = fs.rm;
    let expired = false;
    const spy = vi.spyOn(fs, "rm").mockImplementation(async (...args) => {
      await rm(...args);
      if (!expired && /[\\/]transactions[\\/][a-f0-9-]{36}$/u.test(String(args[0]))) {
        expired = true;
        await vi.advanceTimersByTimeAsync(120_000);
      }
    });
    try {
      await assert.rejects(
        withManualTransferLock(f.ctx, "rollback", mergeOptions, (signal) =>
          rollback(f.ctx, { ...mergeOptions, args: [f.baseHead.snapshotRef], signal }, () => f.backend),
        ),
        /timed out|rollback.*publication/iu,
      );
    } finally {
      spy.mockRestore();
    }
    assert.ok(expired);
    assert.equal(publish.mock.calls.length, 0);
    assert.deepEqual(await readStateForConfig(f.config), before);
    assert.equal(await readLock(), undefined);
  }));

test("a deadline during local merge apply stops the next replacement and keeps committed recovery evidence", () =>
  timedFixture(async (f, root) => {
    const target = path.join(root, "AGENTS.md");
    await fs.writeFile(path.join(root, "settings.json"), '{"local":true}\n');
    await f.remoteEdit("AGENTS.md", "downloaded\n");
    const baseline = await readStateForConfig(f.config);
    const rename = fs.rename;
    let installed = false;
    const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === target && !installed) {
        installed = true;
        await vi.advanceTimersByTimeAsync(120_000);
        await assert.rejects(
          withLock("sync", async () => assert.fail("premature release")),
          { code: "ELOCKED" },
        );
      }
      await rename(from, to);
    });
    try {
      await assert.rejects(
        withManualTransferLock(f.ctx, "sync", mergeOptions, (signal) =>
          mergeSync(f.ctx, { ...mergeOptions, signal }, () => f.backend),
        ),
        /timed out|journal.*retained/iu,
      );
    } finally {
      spy.mockRestore();
    }
    assert.ok(installed);
    const journal = await readMergeJournal(f.config);
    assert.ok(journal?.committedHead);
    await fs.access(journal.backup);
    assert.deepEqual(await readStateForConfig(f.config), baseline);
    assert.equal(await readLock(), undefined);
    const publish = vi.spyOn(f.backend, "publishSnapshot");
    assert.equal(await mergeSync(f.ctx, mergeOptions, () => f.backend), "applied");
    assert.equal(publish.mock.calls.length, 0);
    assert.equal(await fs.readFile(target, "utf8"), "downloaded\n");
  }));
