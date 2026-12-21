import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, type TestContext, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { WebDavSyncBackend } from "../src/engine/backends/webdav/webdav-backend.js";
import { configureEngineHost, engineHost } from "../src/engine/host.js";
import { readMergeJournal } from "../src/engine/recovery/merge-journal.js";
import { loadConfig } from "../src/engine/settings/config.js";
import { regenerateSnapshotIdentity } from "../src/engine/snapshot/snapshot.js";
import { decodeSnapshot } from "../src/engine/snapshot/snapshot-codec.js";
import { readStateForConfig, statePathForConfig } from "../src/engine/state/sync-state-store.js";
import { fileHashMap } from "../src/engine/sync/sync-state.js";
import { runtimePaths } from "../src/runtime/identity.js";
import { createSessionPresence } from "../src/runtime/session-presence.js";
import sync from "../src/sync.js";
import { installEngineFixtureHost } from "./engine-host.js";
import { snapshot, v3WebDavSettings } from "./helpers.js";
import { SyncRpc } from "./pi-rpc-client.js";
import { createRpcFixture, type RpcFixture } from "./pi-rpc-fixture.js";
import { runRegisteredCommand } from "./registered-fixture.js";
import { observeCheckCompletion, observeStartupReport } from "./startup-check-helpers.js";

const extension = path.resolve("packages/pi-sync");
const base = { "AGENTS.md": "original\n", "prompts/a.md": "old A\n", "prompts/b.md": "old B\n" };
const local = { ...base, "AGENTS.md": "local edit\n" };
const remote = { ...base, "prompts/a.md": "remote A\n", "prompts/b.md": "remote B\n" };
const merged = { ...remote, "AGENTS.md": local["AGENTS.md"] };

function image(contents: typeof base) {
  return snapshot(Object.entries(contents).map(([path, value]) => ({ path, content: Buffer.from(value) })));
}

async function configure(
  { agent, storage }: RpcFixture,
  onStartup: "off" | "pull" | "sync",
  onShutdown: "off" | "sync",
) {
  const settings = v3WebDavSettings();
  settings.storageConnections.dav.url = storage.url;
  const home = { ...settings.syncSetups.home, sync: { include: ["AGENTS.md", "prompts"], onStartup, onShutdown } };
  await fs.writeFile(
    path.join(agent, "pi-sync.json"),
    JSON.stringify({ ...settings, version: 10, debug: onStartup !== "off", syncSetups: { home } }),
    { mode: 0o600 },
  );
}

async function rpcFixture(context: TestContext) {
  let directory: string | undefined;
  context.onTestFinished(async () => {
    if (directory) await fs.rm(directory, { recursive: true, force: true });
  });
  const fixture = await createRpcFixture(context, extension);
  directory = (await runtimePaths(fixture.agent)).directory;
  return { ...fixture, directory };
}

async function prepare(context: TestContext) {
  const fixture = await rpcFixture(context);
  const { agent, storage } = fixture;
  vi.stubEnv("HOME", path.join(path.dirname(agent), "home"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agent);
  vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", undefined);
  await configure(fixture, "off", "sync");
  await fs.mkdir(path.join(agent, "prompts"));
  for (const [name, value] of Object.entries(base)) await fs.writeFile(path.join(agent, name), value);
  const writer = fixture.connect();
  await writer.start();
  await writer.command("/sync push --yes", () => false);
  const config = await loadConfig();
  assert.equal(config.backend.type, "webdav");
  const backend = new WebDavSyncBackend(config.backend);
  const head = await backend.readHead();
  assert.ok(head, JSON.stringify(writer.records));
  const baseline = await readStateForConfig(config);
  assert.equal(baseline.lastAppliedSnapshot, head.snapshotId);
  assert.deepEqual(baseline.lastFileHashes, fileHashMap(image(base)));
  await fs.writeFile(path.join(agent, "AGENTS.md"), local["AGENTS.md"]);
  storage.requests.length = 0;
  return { ...fixture, writer, config, backend, head, baseline };
}

let f: Awaited<ReturnType<typeof prepare>>;
beforeEach(async (context) => {
  f = await prepare(context);
});
afterEach(() => {
  vi.unstubAllEnvs();
  installEngineFixtureHost();
});

async function changeRemote() {
  const before = await f.backend.readSnapshot(f.head.snapshotRef);
  const { head } = await f.backend.publishSnapshot(
    regenerateSnapshotIdentity({ ...before, files: image(remote).files }),
    {
      kind: "revision",
      revision: f.head.revision,
    },
  );
  f.storage.requests.length = 0;
  return head;
}

function puts(fragment: string) {
  return f.storage.requests.filter(({ method, path }) => method === "PUT" && path.includes(fragment)).length;
}

async function assertLocal(expected: typeof base) {
  for (const [name, value] of Object.entries(expected))
    assert.equal(await fs.readFile(path.join(f.agent, name), "utf8"), value, name);
  for (const name of ["lock", "lock.guard"])
    await assert.rejects(fs.access(path.join(f.agent, "pi-sync", name)), { code: "ENOENT" });
  await assert.rejects(fs.access(path.join(f.directory, "session-write.json")), { code: "ENOENT" });
  assert.deepEqual(f.requests, []);
}

async function assertUntouched() {
  assert.ok(f.storage.requests.every(({ method }) => method === "GET" || method === "PROPFIND"));
  assert.deepEqual(await readStateForConfig(f.config), f.baseline);
  assert.equal(await readMergeJournal(f.config), undefined);
  for (const name of ["backups", "transactions"])
    await assert.rejects(fs.access(path.join(f.agent, "pi-sync", name)), { code: "ENOENT" });
  await assertLocal(local);
}

async function assertSynced(expected: typeof base) {
  assert.equal(puts("/latest.json"), 1);
  assert.equal(puts("/snapshots/"), 1);
  const head = await f.backend.readHead();
  assert.ok(head);
  const state = await readStateForConfig(f.config);
  assert.equal(state.lastAppliedSnapshot, head.snapshotId);
  assert.equal(state.lastRemoteRevision, head.revision);
  assert.deepEqual(state.lastFileHashes, fileHashMap(image(expected)));
  assert.deepEqual((await f.backend.readSnapshot(head.snapshotRef)).files, image(expected).files);
  assert.equal(await readMergeJournal(f.config), undefined);
  await assertLocal(expected);
}

test("two real Pi processes quitting concurrently can skip but cannot commit the same edit twice", async () => {
  const peer = f.connect();
  await peer.start();
  await Promise.all([f.writer.close(), peer.close()]);
  if (puts("/latest.json") === 0) await assertUntouched();
  else await assertSynced(local);
});

test("shutdown Sync uploads once while another project shares the same root", async (context) => {
  const project = path.join(path.dirname(f.agent), "other-project");
  await fs.mkdir(project);
  const peer = new SyncRpc(path.dirname(f.agent), project, extension, context.signal);
  context.onTestFinished(() => peer.dispose());
  await peer.start();
  await f.writer.close();
  await assertSynced(local);
  await peer.close();
  await assertSynced(local);
});

test("a Pi sharing the agent root does not block a mixed shutdown Sync", async () => {
  const peer = f.connect();
  await peer.start();
  await changeRemote();
  await f.writer.close();
  await assertSynced(merged);
  await peer.call({ type: "get_state" });
  await peer.close();
  await assertSynced(merged);
});

test("a Pi using another agent root does not block a mixed shutdown Sync", async (context) => {
  const other = await rpcFixture(context);
  const peer = other.connect();
  await peer.start();
  await changeRemote();
  await f.writer.close();
  await assertSynced(merged);
  assert.equal(other.storage.requests.length, 0);
  await peer.close();
});

async function unknownRecord() {
  const file = path.join(f.directory, `presence-${randomUUID()}.json`);
  const contents = JSON.stringify({ version: 999 });
  await fs.writeFile(file, contents, { mode: 0o600, flag: "wx" });
  return { file, contents };
}

test("shutdown Sync preserves an unknown presence record and skips without falling back to Push", async () => {
  const { file, contents } = await unknownRecord();
  await f.writer.close();
  assert.equal(await fs.readFile(file, "utf8"), contents);
  assert.equal(f.storage.requests.length, 0);
  await assertUntouched();
});

async function startSync(inject?: () => () => void, action: "pull" | "sync" = "sync") {
  await configure(f, action, "off");
  const mock = createMockPi();
  sync(mock.pi);
  const { ctx, notifications, statuses } = createMockContext({ mode: "rpc", cwd: f.cwd });
  const emit = async (type: "session_start" | "agent_start" | "agent_settled" | "session_shutdown") => {
    const handler = mock.events.get(type)?.[0];
    assert.ok(handler);
    const reason = type === "session_shutdown" ? "reload" : type === "session_start" ? "startup" : undefined;
    await handler({ type, reason }, ctx);
  };
  const done = observeStartupReport(ctx);
  const restore = inject?.();
  try {
    await emit("session_start");
    await done;
    return { ctx, notifications, statuses, emit };
  } finally {
    restore?.();
  }
}

async function beginTransition() {
  const peer = await createSessionPresence(f.agent);
  await peer.publish([], path.join(f.agent, "prompts"));
  return () => peer.publish([], undefined);
}

test("a second RPC startup defers a session transition without a modal or publication and foreground review cancels it", async () => {
  const head = await changeRemote();
  const finish = await beginTransition();
  await configure(f, "sync", "off");
  const peer = f.connect();
  const finished = new Promise<void>((resolve, reject) => {
    const remove = peer.onRecord((record) => {
      if (record.type === "fixture_error") reject(new Error(String(record.error)));
      if (record.method === "notify" && String(record.message).startsWith("pi-sync debug: background startup")) {
        remove();
        resolve();
      }
    });
  });
  await peer.start();
  await finished;
  const notices = peer.records.filter(
    ({ method, message }) => method === "notify" && !String(message).startsWith("pi-sync debug:"),
  );
  assert.deepEqual(
    notices.map(({ message, notifyType }) => [message, notifyType]),
    [["Sync deferred · a live session protects a target path", "info"]],
  );
  assert.ok(!peer.records.some(({ method }) => method === "confirm" || method === "select"));
  await assertUntouched();
  await peer.command("/sync help", () => false);
  await finish();
  await f.writer.close();
  const count = f.storage.requests.length;
  await peer.prompt("ok");
  await peer.close();
  assert.equal(f.storage.requests.length, count);
  assert.deepEqual(await f.backend.readHead(), head);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(await readStateForConfig(f.config), f.baseline);
});

test("a manual mixed Sync only refuses an actual overlap, without requiring the second RPC process to close", async () => {
  await configure(f, "off", "off");
  const head = await changeRemote();
  const peer = f.connect();
  await peer.start();
  const finish = await beginTransition();
  const start = f.writer.records.length;
  await f.writer.command("/sync sync --yes", () => false);
  assert.equal(puts("/latest.json"), 0);
  await assertUntouched();
  const notice = f.writer.records
    .slice(start)
    .find(({ method, notifyType }) => method === "notify" && notifyType === "error");
  assert.match(String(notice?.message), /session transition protects.*retry.*in \/sync/u);
  assert.doesNotMatch(String(notice?.message), /Settings|\/sync diff/u);
  await finish();
  await peer.call({ type: "get_state" });
  assert.deepEqual(await f.backend.readHead(), head);
  await assertUntouched();

  await f.writer.command("/sync sync --yes", () => false);
  await assertSynced(merged);
});

test("a startup Pull with an unrelated peer applies without waiting or publishing", async () => {
  await fs.writeFile(path.join(f.agent, "AGENTS.md"), base["AGENTS.md"]);
  const head = await changeRemote();
  const { emit, statuses } = await startSync(undefined, "pull");
  try {
    assert.notEqual(statuses.get("sync"), "sync waiting");
    assert.equal(puts("/snapshots/"), 0);
    assert.equal(puts("/latest.json"), 0);
    assert.equal((await readStateForConfig(f.config)).lastAppliedSnapshot, head.snapshotId);
    await assertLocal(remote);
    await f.writer.call({ type: "get_state" });
  } finally {
    await emit("session_shutdown");
  }
});

test("a startup Pull waits before backup and rereads local changes at the next eligible event", async () => {
  await fs.writeFile(path.join(f.agent, "AGENTS.md"), base["AGENTS.md"]);
  const head = await changeRemote();
  const finish = await beginTransition();
  const { ctx, emit, statuses } = await startSync(undefined, "pull");
  try {
    assert.equal(statuses.get("sync"), "sync waiting");
    await assertLocal(base);
    await assert.rejects(fs.access(path.join(f.agent, "pi-sync/backups")), { code: "ENOENT" });
    await finish();
    await fs.writeFile(path.join(f.agent, "AGENTS.md"), local["AGENTS.md"]);
    const retry = observeCheckCompletion(ctx);
    await emit("agent_settled");
    await retry.completed;
    assert.equal(statuses.get("sync"), "sync ⇕");
    await assertUntouched();
    assert.deepEqual(await f.backend.readHead(), head);
  } finally {
    await emit("session_shutdown");
  }
});

test("a session transition defers mixed startup Sync before writing, then settled replans from fresh bytes", async () => {
  const previous = await changeRemote();
  const finish = await beginTransition();
  const { ctx, emit, statuses, notifications } = await startSync();
  try {
    assert.equal(statuses.get("sync"), "sync waiting", JSON.stringify(notifications));
    assert.equal(
      notifications.some(({ level }) => level === "warning" || level === "error"),
      false,
    );
    assert.ok(f.storage.requests.some(({ method, path }) => method === "GET" && path.includes("/snapshots/")));
    await assertUntouched();
    assert.deepEqual(await f.backend.readHead(), previous);
    await emit("agent_start");
    await finish();
    const newer = { ...remote, "prompts/b.md": "later remote edit\n" };
    const before = await f.backend.readSnapshot(previous.snapshotRef);
    await f.backend.publishSnapshot(regenerateSnapshotIdentity({ ...before, files: image(newer).files }), {
      kind: "revision",
      revision: previous.revision,
    });
    f.storage.requests.length = 0;
    const fresh = { ...newer, "AGENTS.md": "later edit\n" };
    await fs.writeFile(path.join(f.agent, "AGENTS.md"), fresh["AGENTS.md"]);
    const retry = observeCheckCompletion(ctx);
    await emit("agent_settled");
    await retry.completed;
    await assertSynced(fresh);
  } finally {
    await emit("session_shutdown");
  }
});

test("a startup retry never reuses a baseline removed during the wait", async () => {
  const head = await changeRemote();
  const finish = await beginTransition();
  const { ctx, emit, statuses } = await startSync();
  try {
    assert.equal(statuses.get("sync"), "sync waiting");
    await finish();
    await fs.unlink(statePathForConfig(f.config));
    const retry = observeStartupReport(ctx);
    await emit("agent_settled");
    await retry;
    assert.equal(statuses.get("sync"), "sync ⇕");
    assert.equal(puts("/snapshots/"), 0);
    assert.equal(puts("/latest.json"), 0);
    assert.deepEqual(await f.backend.readHead(), head);
    await assert.rejects(fs.access(statePathForConfig(f.config)), { code: "ENOENT" });
    assert.equal(await readMergeJournal(f.config), undefined);
    await assertLocal(local);
  } finally {
    await emit("session_shutdown");
  }
});

test("an unknown record cancels a deferred startup Sync without another transfer attempt", async () => {
  await changeRemote();
  const finish = await beginTransition();
  const { ctx, emit, statuses } = await startSync();
  try {
    assert.equal(statuses.get("sync"), "sync waiting");
    await finish();
    const { file } = await unknownRecord();
    const count = f.storage.requests.length;
    const retry = observeStartupReport(ctx);
    await emit("agent_settled");
    await retry;
    assert.equal(statuses.get("sync"), "sync skipped");
    await fs.unlink(file);
    await emit("agent_settled");
    assert.equal(statuses.get("sync"), "sync skipped");
    assert.equal(f.storage.requests.length, count);
    await assertUntouched();
  } finally {
    await emit("session_shutdown");
  }
});

test("startup Sync publishes and applies a mixed transfer with a second Pi still active", async () => {
  await changeRemote();
  const { emit } = await startSync();
  try {
    await assertSynced(merged);
    await f.writer.call({ type: "get_state" });
  } finally {
    await emit("session_shutdown");
  }
});

test("startup Sync can publish a pure upload with another Pi still active", async () => {
  const { emit } = await startSync();
  try {
    await assertSynced(local);
    await f.writer.call({ type: "get_state" });
  } finally {
    await emit("session_shutdown");
  }
});

async function recover(expected: typeof base, outcome: "apply" | "retire") {
  await assertLocal(expected);
  assert.deepEqual(await readStateForConfig(f.config), f.baseline);
  const journal = await readMergeJournal(f.config);
  assert.ok(journal);
  const head = await f.backend.readHead();
  assert.equal(head?.snapshotId, outcome === "apply" ? journal.upload.id : journal.expectedHead.snapshotId);
  assert.deepEqual(journal.upload.files, image(merged).files);
  const backup = await fs.readFile(journal.backup);
  assert.deepEqual((await decodeSnapshot(backup)).files, image(local).files);
  const { emit, statuses } = await startSync();
  try {
    assert.equal(statuses.get("sync"), "sync recovery");
    assert.deepEqual(await readMergeJournal(f.config), journal);
    assert.deepEqual(await readStateForConfig(f.config), f.baseline);
    await assertLocal(expected);
  } finally {
    await emit("session_shutdown");
  }
  await configure(f, "off", "off");
  const mock = createMockPi();
  sync(mock.pi);
  const { ctx } = createMockContext({ mode: "rpc", cwd: f.cwd });
  await runRegisteredCommand(mock, ctx, "sync");
  if (outcome === "apply") await assertSynced(merged);
  else {
    assert.equal(puts("/latest.json"), 0);
    assert.equal(puts("/snapshots/"), 1);
    assert.equal(await readMergeJournal(f.config), undefined);
    assert.deepEqual(await readStateForConfig(f.config), f.baseline);
    await assertLocal(expected);
  }
  assert.deepEqual(await f.backend.readHead(), head);
  assert.deepEqual(await fs.readFile(journal.backup), backup);
}

test("a late session transition after staging startup Sync leaves evidence, not another retry", async () => {
  await configure(f, "off", "off");
  await f.writer.close();
  await changeRemote();
  const peer = await createSessionPresence(f.agent);
  f.storage.options.beforeRequest = async ({ method, path: resource }) => {
    if (method === "PUT" && resource.includes("/snapshots/")) await peer.publish([], path.join(f.agent, "prompts"));
  };
  const { emit, statuses } = await startSync();
  try {
    assert.equal(puts("/snapshots/"), 1);
    assert.equal(statuses.get("sync"), "sync recovery");
    const count = f.storage.requests.length;
    await emit("agent_settled");
    assert.equal(f.storage.requests.length, count);
    assert.equal(puts("/latest.json"), 0);
    assert.ok(await readMergeJournal(f.config));
    assert.deepEqual(await readStateForConfig(f.config), f.baseline);
    await assertLocal(local);
  } finally {
    await emit("session_shutdown");
  }
});

for (const phase of ["before", "after"] as const) {
  test(`a session transition ${phase} shutdown publication blocks the next write boundary`, async () => {
    const previous = await changeRemote();
    const peer = await createSessionPresence(f.agent);
    let registered: Promise<void> | undefined;
    f.storage.options.beforeRequest = async ({ method, path: resource }) => {
      if (registered || method !== "GET" || !resource.endsWith("/latest.json")) return;
      if (!puts(phase === "before" ? "/snapshots/" : "/latest.json")) return;
      registered = peer.publish([], path.join(f.agent, "prompts"));
      await registered.catch(() => {});
    };
    await f.writer.close();
    assert.ok(registered);
    await registered;
    await peer.publish([], undefined);
    assert.equal(puts("/snapshots/"), 1);
    if (phase === "before") assert.deepEqual(await f.backend.readHead(), previous);
    await recover(local, phase === "after" ? "apply" : "retire");
  });
}

test("a late transition blocks the first local write after the retry publishes, without a third attempt", async () => {
  await changeRemote();
  const finish = await beginTransition();
  const { ctx, emit, statuses } = await startSync();
  const host = engineHost();
  const protect = host.protectSessionWrite;
  assert.ok(protect);
  let release: (() => Promise<void>) | undefined;
  let writes = 0;
  try {
    assert.equal(statuses.get("sync"), "sync waiting");
    await finish();
    configureEngineHost({
      ...host,
      async protectSessionWrite(targets, action) {
        writes++;
        assert.equal(puts("/latest.json"), 1);
        release = await beginTransition();
        return protect(targets, action);
      },
    });
    const retry = observeStartupReport(ctx);
    await emit("agent_settled");
    await retry;
    assert.equal(writes, 1);
    assert.ok(release);
    assert.equal(statuses.get("sync"), "sync recovery");
    await release();
    const requests = f.storage.requests.length;
    await emit("agent_settled");
    assert.equal(statuses.get("sync"), "sync recovery");
    assert.equal(f.storage.requests.length, requests);
  } finally {
    configureEngineHost(host);
    await emit("session_shutdown");
  }
  await recover(local, "apply");
});

for (const interruption of ["a newly protected session", "an I/O failure"] as const) {
  test(`${interruption} at the second startup write leaves partial apply for foreground recovery`, async () => {
    await configure(f, "off", "off");
    await f.writer.close();
    await changeRemote();
    const second = path.join(f.agent, "prompts/b.md");
    const peer = await createSessionPresence(f.agent);
    let protectedSecond = false;
    const { emit, statuses, notifications } = await startSync(() => {
      if (interruption === "an I/O failure") {
        const rename = fs.rename.bind(fs);
        const fault = vi.spyOn(fs, "rename").mockImplementation(async (source, target) => {
          if (target === second) throw Object.assign(new Error("interrupted second apply"), { code: "EACCES" });
          await rename(source, target);
        });
        return () => fault.mockRestore();
      }
      const host = engineHost();
      const protect = host.protectSessionWrite;
      assert.ok(protect);
      configureEngineHost({
        ...host,
        async protectSessionWrite(targets, action) {
          if (!protectedSecond && targets.includes(second)) {
            protectedSecond = true;
            await peer.publish([second], undefined);
          }
          return protect(targets, action);
        },
      });
      return () => configureEngineHost(host);
    });
    try {
      assert.equal(statuses.get("sync"), "sync recovery", JSON.stringify(notifications));
      if (interruption === "a newly protected session") {
        assert.ok(protectedSecond);
        await peer.publish([], undefined);
      }
      await emit("agent_settled");
      assert.equal(statuses.get("sync"), "sync recovery");
    } finally {
      await emit("session_shutdown");
    }
    await recover({ ...local, "prompts/a.md": remote["prompts/a.md"] }, "apply");
  });
}
