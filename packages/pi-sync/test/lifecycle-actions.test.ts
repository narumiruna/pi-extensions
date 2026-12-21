import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { WebDavSyncBackend } from "../src/engine/backends/webdav/webdav-backend.js";
import { mergeJournalIdentity, readMergeJournal, writeMergeJournal } from "../src/engine/recovery/merge-journal.js";
import { loadConfig, syncCheckConfigFingerprint } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import type { ShutdownAction, StartupAction } from "../src/engine/settings/settings-types.js";
import { regenerateSnapshotIdentity } from "../src/engine/snapshot/snapshot.js";
import { readStateForConfig, statePathForConfig, syncStateFingerprint } from "../src/engine/state/sync-state-store.js";
import { pull, push, syncBoth } from "../src/engine/sync/sync-mutations.js";
import { runtimePaths } from "../src/runtime/identity.js";
import sync from "../src/sync.js";
import { registerFixtureCleanup, snapshot, v3WebDavSettings, withTempHome } from "./helpers.js";
import { mergeOptions } from "./merge-options.js";
import { createMergeFixture } from "./merged-sync-fixture.js";
import { MockWebDavServer } from "./mock-webdav-server.js";
import { observeStartupReport } from "./startup-check-helpers.js";

async function fixture(root: string, onStartup: StartupAction, onShutdown: ShutdownAction, mode = "rpc") {
  const storage = await new MockWebDavServer().start();
  try {
    const original = v3WebDavSettings();
    original.storageConnections.dav.url = storage.url;
    const policy = { include: ["AGENTS.md", "prompts"], onStartup, onShutdown };
    const home = { ...original.syncSetups.home, sync: policy };
    const save = () =>
      fs.writeFile(localConfigPath(), JSON.stringify({ ...original, version: 10, debug: true, syncSetups: { home } }), {
        mode: 0o600,
      });
    const file = path.join(root, "AGENTS.md");
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(file, "base");
    await save();
    await push(createMockContext({ mode: "rpc" }).ctx, mergeOptions);
    const config = await loadConfig();
    assert.equal(config.backend.type, "webdav");
    const backend = new WebDavSyncBackend(config.backend);
    const baseline = await readStateForConfig(config);
    const changeRemote = async (content = "incoming") => {
      const head = await backend.readHead();
      assert.ok(head);
      const current = await backend.readSnapshot(head.snapshotRef);
      const files = snapshot([{ path: "AGENTS.md", content: Buffer.from(content) }]).files;
      await backend.publishSnapshot(regenerateSnapshotIdentity({ ...current, files }), {
        kind: "revision",
        revision: head.revision,
      });
      storage.requests.length = 0;
    };
    storage.requests.length = 0;
    const mock = createMockPi();
    const interaction = vi.fn(async () => false);
    const { ctx, notifications, statuses } = createMockContext({
      mode,
      confirm: interaction,
      custom: interaction,
      reload: interaction,
    });
    const completed = observeStartupReport(ctx);
    sync(mock.pi);
    const { directory } = await runtimePaths(root);
    registerFixtureCleanup(() => fs.rm(directory, { recursive: true, force: true }));
    registerFixtureCleanup(async () => {
      await mock.events.get("session_shutdown")?.[0]?.({ reason: "reload" }, ctx);
    });
    const start = async () => {
      await mock.events.get("session_start")?.[0]?.({ reason: "startup" }, ctx);
      if (onStartup !== "off" && (mode === "rpc" || mode === "tui")) await completed;
    };
    const end = async (reason?: string) => {
      const handler = mock.events.get("session_shutdown")?.[0];
      assert.ok(handler);
      await Promise.all([handler({ reason }, ctx), handler({ reason }, ctx)]);
      assert.equal(interaction.mock.calls.length, 0);
      for (const name of ["lock", "lock.guard"])
        await assert.rejects(fs.access(path.join(root, "pi-sync", name)), { code: "ENOENT" });
    };
    const headWrites = () =>
      storage.requests.filter((r) => r.method === "PUT" && r.path.endsWith("/latest.json")).length;
    return {
      storage,
      start,
      end,
      baseline,
      changeRemote,
      backend,
      config,
      file,
      headWrites,
      notifications,
      statuses,
      policy,
      save,
    };
  } catch (error) {
    await storage.close();
    throw error;
  }
}

for (const onStartup of ["off", "check", "pull", "sync"] as const)
  for (const onShutdown of ["off", "push", "sync"] as const)
    test(`startup ${onStartup} and shutdown ${onShutdown} run independently without sessions`, () =>
      withTempHome(async (root) => {
        const f = await fixture(root, onStartup, onShutdown);
        try {
          await f.changeRemote();
          await f.start();
          const applied = onStartup === "pull" || onStartup === "sync";
          assert.equal(
            await fs.readFile(f.file, "utf8"),
            applied ? "incoming" : "base",
            JSON.stringify(f.notifications),
          );
          assert.equal(f.storage.requests.length === 0, onStartup === "off");
          assert.ok(f.storage.requests.every((r) => r.method === "GET"));
          const state = await readStateForConfig(f.config);
          if (applied) assert.notEqual(state.lastAppliedSnapshot, f.baseline.lastAppliedSnapshot);
          else assert.deepEqual(state, f.baseline);
          if (onStartup === "check") assert.equal(f.statuses.get("sync"), "sync ⇣");
          if (applied) await fs.writeFile(f.file, "outgoing");
          f.storage.requests.length = 0;
          await f.end("quit");
          assert.equal(f.headWrites(), applied && onShutdown !== "off" ? 1 : 0, JSON.stringify(f.notifications));
          if (onShutdown === "off" || (!applied && onShutdown === "push")) assert.equal(f.storage.requests.length, 0);
          assert.equal(
            await fs.readFile(f.file, "utf8"),
            applied ? "outgoing" : onShutdown === "sync" ? "incoming" : "base",
          );
          const head = await f.backend.readHead();
          assert.ok(head);
          const remote = await f.backend.readSnapshot(head.snapshotRef);
          assert.deepEqual(
            remote.files.map((file) => file.path),
            ["AGENTS.md"],
          );
          assert.equal(
            Buffer.from(remote.files[0].contentBase64, "base64").toString(),
            applied && onShutdown !== "off" ? "outgoing" : "incoming",
          );
        } finally {
          await f.storage.close();
        }
      }));

for (const action of ["push", "sync"] as const)
  for (const [reason, mode] of [
    ["new", "rpc"],
    ["resume", "tui"],
    ["fork", "rpc"],
    ["reload", "tui"],
    ["unknown", "rpc"],
    [undefined, "rpc"],
    ["quit", "print"],
    ["quit", "json"],
  ] as const)
    test(`explicit shutdown ${action} skips ${reason} in ${mode}`, () =>
      withTempHome(async (root) => {
        const f = await fixture(root, mode === "print" || mode === "json" ? "sync" : "off", action, mode);
        try {
          await fs.writeFile(f.file, "outgoing");
          await f.start();
          await f.end(reason);
          assert.deepEqual(f.storage.requests, []);
          assert.deepEqual(await readStateForConfig(f.config), f.baseline);
        } finally {
          await f.storage.close();
        }
      }));

test("startup Pull clears the observation when a new remote snapshot has the same selected content", () =>
  withTempHome(async (root) => {
    const f = await fixture(root, "pull", "off");
    try {
      await f.changeRemote("base");
      const head = await f.backend.readHead();
      assert.ok(head);
      assert.notEqual(head.snapshotId, f.baseline.lastAppliedSnapshot);
      await f.start();
      assert.ok(f.storage.requests.some(({ path }) => path.includes("/snapshots/")));
      assert.ok(f.storage.requests.every(({ method }) => method === "GET"));
      assert.equal(f.statuses.get("sync"), undefined, JSON.stringify(f.notifications));
      assert.deepEqual(await readStateForConfig(f.config), f.baseline);
      assert.equal(await fs.readFile(f.file, "utf8"), "base");
      await assert.rejects(fs.access(path.join(root, "pi-sync/backups")), { code: "ENOENT" });
      await f.end("reload");
    } finally {
      await f.storage.close();
    }
  }));

for (const phase of ["startup", "shutdown"] as const)
  test(`${phase} Sync reports the publication failure and retains recovery evidence`, () =>
    withTempHome(async (root) => {
      const f = await fixture(root, phase === "startup" ? "sync" : "off", phase === "shutdown" ? "sync" : "off");
      try {
        await fs.writeFile(f.file, "outgoing");
        f.storage.options.failLatestPut = true;
        await f.start();
        if (phase === "startup") assert.equal(f.statuses.get("sync"), "sync recovery");
        await f.end("quit");
        assert.equal(f.headWrites(), 1);
        const warning = f.notifications.find(({ level }) => level === "warning")?.message ?? "";
        assert.match(warning, /Transfer failure: .*500/u);
        assert.match(warning, /Recovery required/u);
        const journal = await readMergeJournal(f.config);
        assert.ok(journal);
        await fs.access(journal.backup);
        assert.deepEqual(await readStateForConfig(f.config), f.baseline);
        assert.equal((await f.backend.readHead())?.snapshotId, f.baseline.lastAppliedSnapshot);
      } finally {
        await f.storage.close();
      }
    }));

for (const scenario of [
  "local only",
  "both changed",
  "edit after inspection",
  "edit before apply",
  "new file before apply",
  "settings revoked",
] as const)
  test(`Pull only preserves pending local content: ${scenario}`, () =>
    withTempHome(async (root) => {
      const f = await fixture(root, "pull", "off");
      try {
        if (scenario !== "local only") await f.changeRemote();
        if (scenario === "local only" || scenario === "both changed") await fs.writeFile(f.file, "mine");
        let heads = 0;
        let revoked = false;
        f.storage.options.beforeRequest = async (request) => {
          if (!request.path.endsWith("/latest.json")) return;
          heads++;
          if (
            (heads === 1 && scenario === "edit after inspection") ||
            (heads === 4 && scenario === "edit before apply")
          )
            await fs.writeFile(f.file, "mine");
          if (heads === 4 && scenario === "new file before apply") {
            await fs.mkdir(path.join(root, "prompts"));
            await fs.writeFile(path.join(root, "prompts/mine.md"), "mine");
          }
          if (heads === 3 && scenario === "settings revoked") {
            f.policy.onStartup = "off";
            await f.save();
            revoked = true;
          }
        };
        await f.start();
        await f.end("reload");
        if (scenario === "settings revoked") assert.ok(revoked);
        if (scenario === "new file before apply")
          assert.equal(await fs.readFile(path.join(root, "prompts/mine.md"), "utf8"), "mine");
        assert.equal(
          await fs.readFile(f.file, "utf8"),
          scenario === "settings revoked" || scenario === "new file before apply" ? "base" : "mine",
        );
        assert.ok(f.storage.requests.every((r) => r.method === "GET"));
        assert.deepEqual(await readStateForConfig(f.config), f.baseline);
        assert.equal(await readMergeJournal(f.config), undefined);
        if (scenario !== "edit before apply" && scenario !== "new file before apply")
          await assert.rejects(fs.access(path.join(root, "pi-sync/backups")), { code: "ENOENT" });
      } finally {
        await f.storage.close();
      }
    }));

for (const onShutdown of ["push", "sync"] as const) {
  test(`${onShutdown} rechecks quit authorization after staging and before committing the remote head`, () =>
    withTempHome(async (root) => {
      const f = await fixture(root, "off", onShutdown);
      try {
        await fs.writeFile(f.file, "outgoing");
        let staged = false;
        f.storage.options.beforeRequest = async ({ method, path }) => {
          if (method === "PUT" && path.includes("/snapshots/")) {
            f.policy.onShutdown = "off";
            await f.save();
            staged = true;
          }
        };
        await f.start();
        await f.end("quit");
        assert.ok(staged);
        assert.equal(f.headWrites(), 0);
        assert.equal((await f.backend.readHead())?.snapshotId, f.baseline.lastAppliedSnapshot);
        assert.deepEqual(await readStateForConfig(f.config), f.baseline);
        assert.equal(Boolean(await readMergeJournal(f.config)), onShutdown === "sync");
      } finally {
        await f.storage.close();
      }
    }));

  test(`explicit startup Pull and shutdown ${onShutdown} refuse to choose an initial source`, () =>
    withTempHome(async (root) => {
      const f = await fixture(root, "pull", onShutdown);
      try {
        await f.changeRemote();
        await fs.rm(statePathForConfig(f.config));
        await f.start();
        await f.end("quit");
        assert.ok(f.storage.requests.every(({ method }) => method === "GET"));
        assert.equal(await fs.readFile(f.file, "utf8"), "base");
        assert.equal((await readStateForConfig(f.config)).lastAppliedSnapshot, undefined);
        assert.equal(await readMergeJournal(f.config), undefined);
      } finally {
        await f.storage.close();
      }
    }));
}

test("Push only refuses a divergent remote and does not apply it locally", () =>
  withTempHome(async (root) => {
    const f = await fixture(root, "off", "push", "tui");
    try {
      await f.changeRemote();
      await fs.writeFile(f.file, "mine");
      await f.start();
      await f.end("quit");
      assert.ok(f.storage.requests.length > 0 && f.storage.requests.every((r) => r.method === "GET"));
      assert.deepEqual(await readStateForConfig(f.config), f.baseline);
      assert.equal(await fs.readFile(f.file, "utf8"), "mine");
    } finally {
      await f.storage.close();
    }
  }));

test("quit aborts a stalled Sync at the shutdown deadline and releases the operation lock", () =>
  withTempHome(async (root) => {
    const f = await fixture(root, "off", "sync");
    const deadline = new AbortController();
    const timer = vi.spyOn(AbortSignal, "timeout");
    try {
      await fs.writeFile(f.file, "outgoing");
      await f.start();
      timer.mockReturnValueOnce(deadline.signal);
      f.storage.options.beforeRequest = async () => deadline.abort(new DOMException("timeout", "TimeoutError"));
      await f.end("quit");
      assert.equal(timer.mock.calls[0]?.[0], 30_000);
      assert.equal(f.storage.requests.length, 1);
      assert.equal(f.headWrites(), 0);
      assert.deepEqual(await readStateForConfig(f.config), f.baseline);
    } finally {
      timer.mockRestore();
      await f.storage.close();
    }
  }));

test("automatic actions cannot borrow another direction, setup, or trigger", () =>
  withTempHome(async (root) => {
    const f = await createMergeFixture(root);
    const settings = JSON.parse(await fs.readFile(localConfigPath(), "utf8"));
    const policy = settings.syncSetups.home.sync;
    delete policy.automatic;
    Object.assign(policy, { onStartup: "pull", onShutdown: "sync" });
    await fs.writeFile(localConfigPath(), JSON.stringify({ ...settings, version: 10 }));
    const config = await loadConfig();
    const input = { ...mergeOptions, auto: true, automaticFingerprint: syncCheckConfigFingerprint(config) };
    const factory = vi.fn(() => f.backend);
    for (const options of [
      input,
      { ...input, automaticAction: "startup-sync" as const },
      { ...input, automaticAction: "startup-pull" as const },
      { ...input, automaticAction: "shutdown-sync" as const, force: true },
      { ...input, automaticAction: "shutdown-sync" as const, setup: "home" },
      {
        ...input,
        automaticAction: "shutdown-sync" as const,
        automaticFingerprint: syncCheckConfigFingerprint(f.config),
      },
    ])
      await assert.rejects(syncBoth(f.ctx, options, factory), /not authorized/);
    await assert.rejects(pull(f.ctx, { ...input, automaticAction: "shutdown-sync" }, factory), /not authorized/);
    await assert.rejects(
      push(f.ctx, { ...input, automaticAction: "shutdown-push" }, undefined, factory),
      /not authorized/,
    );
    assert.equal(factory.mock.calls.length, 0);
  }));

test("startup Pull and shutdown Sync never replay a pending merge; disabling both keeps it recoverable", () =>
  withTempHome(async (root) => {
    const f = await fixture(root, "pull", "sync");
    try {
      await f.changeRemote();
      const head = await f.backend.readHead();
      assert.ok(head);
      const before = await f.backend.readSnapshot(f.baseline.lastAppliedSnapshot as string);
      const after = await f.backend.readSnapshot(head.snapshotRef);
      const journal = {
        version: 1 as const,
        identity: mergeJournalIdentity(f.config, f.backend.identity),
        before,
        after,
        upload: after,
        expectedHead: head,
        committedHead: head,
        applyOnly: true as const,
        backup: "retained",
        stateIdentity: syncStateFingerprint(f.baseline),
      };
      await writeMergeJournal(f.config, journal);
      f.storage.requests.length = 0;
      await f.start();
      assert.equal(f.statuses.get("sync"), "sync recovery");
      await f.end("quit");
      assert.equal(f.headWrites(), 0);
      assert.equal(await fs.readFile(f.file, "utf8"), "base");
      f.policy.onStartup = "off";
      f.policy.onShutdown = "off";
      await f.save();
      assert.deepEqual(await readMergeJournal(f.config), journal);
      assert.deepEqual(await readStateForConfig(f.config), f.baseline);
    } finally {
      await f.storage.close();
    }
  }));
