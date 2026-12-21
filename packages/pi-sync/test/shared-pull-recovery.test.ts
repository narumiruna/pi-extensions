import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { parseOptions } from "../src/commands/command.js";
import type { CommandOptions } from "../src/commands/command-types.js";
import { applySnapshotTransaction } from "../src/engine/snapshot/snapshot-transaction.js";
import { pendingTransactionEntries } from "../src/engine/snapshot/snapshot-transaction-directory.js";
import { readLock, withLock } from "../src/engine/state/lock.js";
import { createLocalOwner, installLocalHost, withLocalOwner } from "../src/runtime/local-host.js";
import { createSessionPresence } from "../src/runtime/session-presence.js";
import { sessionPresence } from "../src/runtime/session-presence-binding.js";
import { startSession } from "../src/sync/automatic-sync.js";
import { pull, rollback, syncBoth } from "../src/sync/sync-operations.js";
import { v3WebDavSettings, withTempHome } from "./helpers.js";

for (const route of ["pull", "manager", "force", "sync", "rollback", "startup", "timeout"] as const) {
  test(`${route} restores the pending local transaction without starting a second transfer`, () =>
    withTempHome(async (root) => {
      await fs.mkdir(root, { recursive: true });
      const target = path.join(root, "AGENTS.md");
      await fs.writeFile(target, "before");
      const crash = new AbortController();
      const rename = fs.rename.bind(fs);
      const interrupted = vi.spyOn(fs, "rename").mockImplementation(async (source, destination) => {
        await rename(source, destination);
        if (destination === target) crash.abort();
      });
      try {
        await assert.rejects(
          applySnapshotTransaction(
            { deletes: [], writes: [{ target, content: Buffer.from("after") }] },
            { signal: crash.signal },
          ),
          /guarded transaction evidence retained/u,
        );
      } finally {
        interrupted.mockRestore();
      }
      assert.equal(await fs.readFile(target, "utf8"), "after");
      assert.equal((await pendingTransactionEntries()).length, 1);
      const { ctx, notifications } = createMockContext({ mode: "rpc" });
      installLocalHost();
      const owner = createLocalOwner(ctx);
      const signal = new AbortController().signal;
      await sessionPresence(root, owner.manager).start(signal);
      if (route === "startup") {
        const settings = v3WebDavSettings({ automatic: true });
        await fs.writeFile(path.join(root, "pi-sync.json"), JSON.stringify(settings), { mode: 0o600 });
      }
      const transition = await createSessionPresence(root);
      await transition.publish([], root);
      const recover = () =>
        withLocalOwner(owner, ctx, async (owned) => {
          if (route === "startup") {
            const started = await startSession(owned, signal);
            assert.equal(started.recovered, true);
            assert.equal(started.config, undefined);
            return "cancelled";
          }
          const options: CommandOptions = { ...parseOptions(route === "force" ? ["--force"] : []), signal };
          if (route === "sync") return syncBoth(owned, options);
          if (route === "rollback") return rollback(owned, { ...options, args: ["previous"] });
          if (route === "manager")
            options.directionalAction = {
              intent: "reject-conflicts",
              validate: () => assert.fail("No new directional transfer should start during recovery."),
            };
          return pull(owned, options);
        });
      await assert.rejects(recover(), /session transition protects/u);
      assert.equal(await fs.readFile(target, "utf8"), "after");
      assert.equal((await pendingTransactionEntries()).length, 1);
      await transition.publish([path.join(root, "sessions", "other.jsonl")], undefined);
      if (route === "timeout") {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
        const copyFile = fs.copyFile;
        const slowCopy = vi.spyOn(fs, "copyFile").mockImplementation(async (...args) => {
          await vi.advanceTimersByTimeAsync(120_000);
          assert.equal((await readLock())?.command, "recovery");
          await assert.rejects(
            withLock("sync", async () => assert.fail()),
            { code: "ELOCKED" },
          );
          return copyFile(...args);
        });
        try {
          await assert.rejects(recover(), { name: "TimeoutError" });
          assert.ok(notifications.some(({ message }) => /Waiting for safe cleanup/u.test(message)));
          assert.equal(await readLock(), undefined);
          assert.equal(await fs.readFile(target, "utf8"), "after");
          assert.equal((await pendingTransactionEntries()).length, 1);
        } finally {
          slowCopy.mockRestore();
          vi.useRealTimers();
        }
      }
      const result = await recover();
      assert.equal(result, route === "rollback" ? undefined : "cancelled");
      assert.ok(notifications.some(({ message }) => /No new transfer ran/u.test(message)));
      assert.equal(await fs.readFile(target, "utf8"), "before");
      assert.equal((await pendingTransactionEntries()).length, 0);
    }));
}
