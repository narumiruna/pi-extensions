import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { configureEngineHost, engineHost } from "../src/engine/host.js";
import { loadConfig } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { createSnapshot } from "../src/engine/snapshot/snapshot.js";
import { applySnapshot } from "../src/engine/snapshot/snapshot-apply.js";
import { recoverPendingSnapshotTransactions } from "../src/engine/snapshot/snapshot-transaction.js";
import { readStateForConfig } from "../src/engine/state/sync-state-store.js";
import { pull, rollback } from "../src/engine/sync/sync-mutations.js";
import { hasLocalChanges } from "../src/engine/sync/sync-state.js";
import { v3S3Settings, withTempHome } from "./helpers.js";
import { MemorySyncBackend } from "./memory-sync-backend.js";
import { mergeOptions } from "./merge-options.js";
import { caseInsensitiveLookup } from "./snapshot-queue-fixture.js";

async function fixture(root: string, logical = "AGENTS.md", actual = "agents.md", ...otherPaths: string[]) {
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(localConfigPath(), JSON.stringify(v3S3Settings({ include: [logical, ...otherPaths] })));
  const config = await loadConfig();
  const scan = () => createSnapshot(config.snapshotIdentity, config);
  const empty = await scan();
  const backend = new MemorySyncBackend();
  await backend.publishSnapshot(empty, { kind: "missing" });
  const target = path.join(root, actual);
  await fs.writeFile(target, "original");
  const local = await scan();
  assert.deepEqual(
    local.files.map((file) => file.path),
    [logical],
  );
  const state = () => readStateForConfig(config);
  const run = (direction: "pull" | "rollback", confirm?: (title: string, body: string) => Promise<boolean>) => {
    const { ctx } = createMockContext({ mode: "rpc", confirm });
    const options = { ...mergeOptions, yes: !confirm };
    return direction === "pull"
      ? pull(ctx, options, () => backend)
      : rollback(ctx, { ...options, args: [empty.id] }, () => backend);
  };
  return { config, backend, target, empty, local, state, run, scan };
}

for (const direction of ["pull", "rollback"] as const) {
  for (const emulate of [false, true])
    test(`${direction} removes the backed-up spelling with ${emulate ? "case-insensitive" : "native"} lookup`, async () =>
      withTempHome(async (root) => {
        const f = await fixture(root);
        const restore = emulate ? await caseInsensitiveLookup(root) : undefined;
        try {
          await f.run(direction);
          const dir = path.join(root, "pi-sync/backups");
          const backups = await fs.readdir(dir);
          assert.equal(backups.length, 1);
          const backup = JSON.parse(gunzipSync(await fs.readFile(path.join(dir, backups[0] ?? ""))).toString());
          assert.deepEqual(backup.files, f.local.files);
          assert.ok(!(await fs.readdir(root)).some((name) => name.toLowerCase() === "agents.md"));
          const state = await f.state();
          assert.equal(state.lastAppliedSnapshot, (await f.backend.readHead())?.snapshotId);
          assert.deepEqual(state.lastFileHashes, {});
          assert.equal(hasLocalChanges(await f.scan(), state, f.config), false);
        } finally {
          restore?.();
        }
      }));

  for (const action of ["cancel", "rename", "replace"] as const)
    test(`${direction} reviews the actual path once and preserves the file on ${action}`, async () =>
      withTempHome(async (root) => {
        const f = await fixture(root, "custom.md", "Custom.md");
        const state = await f.state();
        const head = await f.backend.readHead();
        const renamed = path.join(root, "CUSTOM.md");
        let body = "";
        const run = f.run(direction, async (_, preview) => {
          body = preview;
          if (action === "rename") await fs.rename(f.target, renamed);
          if (action === "replace") {
            await fs.rename(f.target, path.join(root, "previous"));
            await fs.writeFile(f.target, "original");
          }
          return action !== "cancel";
        });
        if (action === "cancel") await run;
        else await assert.rejects(run, /changed|review/i);
        assert.match(body, /Changes: 0 add · 0 update · 1 remove/);
        assert.match(body, /Remove locally: Custom.md/);
        assert.equal(await fs.readFile(action === "rename" ? renamed : f.target, "utf8"), "original");
        assert.deepEqual(await f.state(), state);
        assert.deepEqual(await f.backend.readHead(), head);
      }));
}

for (const direction of ["pull", "rollback"] as const) {
  for (const change of ["missing", "edited", "nested", "backup"] as const)
    test(`${direction} --yes refuses a ${change} change during local backup`, () =>
      withTempHome(async (root) => {
        const f = await fixture(root, "AGENTS.md", "agents.md", "skills");
        const nested = path.join(root, "skills/a");
        if (change === "nested") {
          await fs.mkdir(path.dirname(nested));
          await fs.writeFile(nested, "reviewed");
        }
        const head = await f.backend.readHead();
        const state = await f.state();
        const open = fs.open.bind(fs);
        let changed = false;
        const spy = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
          const file = String(args[0]);
          if (!changed && file.endsWith(".json.gz")) {
            if (change === "missing") await fs.unlink(f.target);
            if (change === "edited") await fs.writeFile(f.target, "newer");
            if (change === "nested") await fs.writeFile(nested, "newer");
            if (change === "backup" && args[1] !== "wx") await fs.writeFile(file, "invalid");
            changed = change !== "backup" || args[1] !== "wx";
          }
          return open(...args);
        });
        try {
          await assert.rejects(f.run(direction), /changed|backup could not be verified/i);
          assert.ok(changed);
        } finally {
          spy.mockRestore();
        }
        if (change === "nested") assert.equal(await fs.readFile(nested, "utf8"), "newer");
        if (change === "missing") await assert.rejects(fs.access(f.target), { code: "ENOENT" });
        else assert.equal(await fs.readFile(f.target, "utf8"), change === "edited" ? "newer" : "original");
        assert.deepEqual(await f.state(), state);
        assert.deepEqual(await f.backend.readHead(), head);
      }));
}

for (const collision of ["file", "directory", "symlink"] as const)
  test(`an exact file and a case-variant ${collision} cannot authorize deletion`, async ({ skip }) =>
    withTempHome(async (root) => {
      const f = await fixture(root, "AGENTS.md", "AGENTS.md");
      const second = path.join(root, "agents.md");
      if (existsSync(second) || (collision === "symlink" && process.platform === "win32")) return skip();
      if (collision === "symlink") await fs.symlink(f.target, second);
      else if (collision === "directory") await fs.mkdir(second);
      else await fs.writeFile(second, "unreviewed");
      const state = await f.state();
      await assert.rejects(f.run("pull"), /ambiguous spelling/);
      assert.equal(await fs.readFile(f.target, "utf8"), "original");
      await fs.lstat(second);
      assert.deepEqual(await f.state(), state);
    }));

test("selected deletion refuses a hard link even with the same content", () =>
  withTempHome(async (root) => {
    const f = await fixture(root);
    await fs.link(f.target, path.join(root, "sibling"));
    await assert.rejects(f.run("pull"), /preimage changed|unsafe/i);
    assert.equal(await fs.readFile(f.target, "utf8"), "original");
  }));

test("a writer in the physical file queue takes precedence over a reviewed deletion", () =>
  withTempHome(async (root) => {
    const f = await fixture(root);
    const host = engineHost();
    const state = await f.state();
    let wrote = false;
    configureEngineHost({
      ...host,
      async mutate(target, action) {
        if (target === f.target && !wrote) {
          await host.mutate(target, () => fs.writeFile(target, "queued writer"));
          wrote = true;
        }
        return host.mutate(target, action);
      },
    });
    try {
      await assert.rejects(f.run("pull"), /preimage changed/i);
      assert.ok(wrote);
      assert.equal(await fs.readFile(f.target, "utf8"), "queued writer");
      assert.deepEqual(await f.state(), state);
    } finally {
      configureEngineHost(host);
    }
  }));

test("a new spelling after queue reservation prevents deletion before the first mutation", async ({ skip }) =>
  withTempHome(async (root) => {
    const f = await fixture(root);
    const other = path.join(root, "AGENTS.md");
    if (existsSync(other)) return skip();
    let started = false;
    await assert.rejects(
      applySnapshot(f.empty, new Set(), {
        include: ["AGENTS.md"],
        reviewedLocal: f.local,
        validateApplyReview: () => fs.writeFile(other, "newer", { flag: "wx" }),
        onApplyStart: () => {
          started = true;
        },
      }),
      /spelling changed/,
    );
    assert.equal(started, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original");
    assert.equal(await fs.readFile(other, "utf8"), "newer");
  }));

test("a new alias after removal cannot be accepted as a clean deletion", async ({ skip }) =>
  withTempHome(async (root) => {
    const f = await fixture(root);
    const sibling = path.join(root, "AGENTS.md");
    if (existsSync(sibling)) return skip();
    let checks = 0;
    await assert.rejects(
      applySnapshot(f.empty, new Set(), {
        include: ["AGENTS.md"],
        validateApplyReview: async () => {
          if (++checks === 2) await fs.writeFile(sibling, "newer", { flag: "wx" });
        },
      }),
      /spelling changed/,
    );
    assert.equal(await fs.readFile(sibling, "utf8"), "newer");
    assert.equal(await fs.readFile(f.target, "utf8"), "original");
  }));

test("a noncanonical settings deletion refuses a session-root change without journal evidence", () =>
  withTempHome(async (root) => {
    await fs.mkdir(root, { recursive: true });
    const options = { include: ["settings.json", "sessions"] };
    const empty = await createSnapshot("test", options);
    const file = path.join(root, "SETTINGS.JSON");
    const content = JSON.stringify({ sessionDir: path.join(root, "other") });
    await fs.writeFile(file, content);
    await assert.rejects(applySnapshot(empty, new Set(), options), /session root/);
    assert.equal(await fs.readFile(file, "utf8"), content);
  }));

test("protected and excluded selections do not remove physical variants", () =>
  withTempHome(async (root) => {
    const f = await fixture(root);
    const options = { include: ["AGENTS.md"] };
    await applySnapshot(f.empty, new Set(["AGENTS.md"]), options);
    await applySnapshot(f.empty, new Set(), { ...options, exclude: ["agents.md"] });
    assert.equal(await fs.readFile(f.target, "utf8"), "original");
  }));

test("a custom variant requires the reviewed logical hash and removes only the physical file", () =>
  withTempHome(async (root) => {
    const f = await fixture(root, "custom.md", "Custom.md");
    const options = { include: ["custom.md"], reviewedLocal: f.local };
    await assert.rejects(
      applySnapshot(f.empty, new Set(), { ...options, expectedFileHashes: { "custom.md": null } }),
      /deletion preimage changed/,
    );
    assert.equal(await fs.readFile(f.target, "utf8"), "original");
    await f.run("pull");
    await assert.rejects(fs.access(f.target), { code: "ENOENT" });
    assert.equal(hasLocalChanges(await f.scan(), await f.state(), f.config), false);
  }));

for (const newer of [false, true])
  test(`cancelled physical deletion ${newer ? "preserves a newer writer" : "restores spelling and bytes"}`, async () =>
    withTempHome(async (root) => {
      const f = await fixture(root);
      const controller = new AbortController();
      const rm = fs.rm.bind(fs);
      const removal = vi.spyOn(fs, "rm").mockImplementation(async (target, options) => {
        await rm(target, options);
        if (target === f.target) controller.abort();
      });
      try {
        await assert.rejects(
          applySnapshot(f.empty, new Set(), {
            include: ["AGENTS.md"],
            signal: controller.signal,
            reviewedLocal: f.local,
          }),
          /cancelled/,
        );
      } finally {
        removal.mockRestore();
      }
      assert.ok(!(await fs.readdir(root)).includes("agents.md"));
      if (newer) {
        await fs.writeFile(f.target, "newer");
        await assert.rejects(recoverPendingSnapshotTransactions(), /newer bytes/);
      } else await recoverPendingSnapshotTransactions();
      assert.ok((await fs.readdir(root)).includes("agents.md"));
      assert.equal(await fs.readFile(f.target, "utf8"), newer ? "newer" : "original");
    }));
