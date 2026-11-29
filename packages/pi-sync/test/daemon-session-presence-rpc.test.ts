import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { type ClientFacts, findDaemon } from "@narumitw/pi-sync-daemon";
import { beforeEach, describe, test } from "vitest";
import { snapshotPath, WebDavSyncBackend } from "../src/backends/webdav/webdav-backend.js";
import { configFromSettings } from "../src/settings/config.js";
import { validateSettingsDocument } from "../src/settings/settings-validation.js";
import { createRpcFixture, type RpcFixture } from "./daemon-rpc-fixture.js";
import { startObservableRpcOwner } from "./daemon-rpc-owner.js";
import { adoptFixtureRoot } from "./daemon-test-helpers.js";
import { snapshot, v3WebDavSettings } from "./data-fixtures.js";

const timestamp = "2026-01-01T00:00:00.000Z";
const cases = [
  { name: "cold B with only its open session", reload: false, includeInactive: false },
  { name: "cold B with an additional inactive session", reload: false, includeInactive: true },
  { name: "reloaded B (positive control)", reload: true, includeInactive: true },
];

function session(cwd: string, id: string) {
  return `${JSON.stringify({ type: "session", version: 3, id, cwd, timestamp })}\n`;
}

function renamedSession(local: string, name: string) {
  const last = JSON.parse(local.trimEnd().split("\n").at(-1) ?? "") as { type: string; id: string };
  const parentId = last.type === "session" ? null : last.id;
  return `${local}${JSON.stringify({ type: "session_info", id: "abc12345", parentId, name, timestamp })}\n`;
}

async function preparePull(fixture: RpcFixture, { reload, includeInactive }: (typeof cases)[number]) {
  const { agent, cwd, storage } = fixture;
  const settingsFile = path.join(agent, "pi-sync.json");
  const sessionDir = path.join(path.dirname(agent), "sessions");
  const activeFile = path.join(sessionDir, "existing.jsonl");
  await fs.unlink(settingsFile);
  await fs.mkdir(sessionDir);
  await fs.writeFile(activeFile, session(cwd, "existing"));
  const b = await fixture.connectBeforeDaemon(sessionDir, activeFile);
  const original = await b.start();
  assert.equal(original.sessionFile, activeFile);
  assert.equal(original.sessionId, "existing");
  await assert.rejects(fs.stat(settingsFile), { code: "ENOENT" });
  assert.equal(await findDaemon(agent), undefined, "B must be open before any daemon exists");
  assert.equal(storage.requests.length, 0, "Unconfigured startup must not contact WebDAV");

  const activeRemote = renamedSession(await fs.readFile(activeFile, "utf8"), "Remote active title");
  const files = [{ path: "sessions/existing.jsonl", content: Buffer.from(activeRemote) }];
  const inactiveFile = path.join(sessionDir, "inactive.jsonl");
  const inactiveRemote = includeInactive
    ? renamedSession(session(cwd, "inactive"), "Remote inactive title")
    : undefined;
  if (inactiveRemote !== undefined) {
    await fs.writeFile(inactiveFile, session(cwd, "inactive"));
    files.push({ path: "sessions/inactive.jsonl", content: Buffer.from(inactiveRemote) });
  }
  const settings = v3WebDavSettings({ include: ["sessions"] });
  settings.storageConnections.dav.url = storage.url;
  await fs.writeFile(settingsFile, JSON.stringify(settings), { mode: 0o600 });
  const config = configFromSettings(validateSettingsDocument(settings));
  assert.equal(config.backend.type, "webdav");
  const { head } = await new WebDavSyncBackend(config.backend).publishSnapshot(
    { ...snapshot(files), profile: config.snapshotIdentity, selection: { version: 1, include: ["sessions"] } },
    { kind: "missing" },
  );
  const remotePath = new URL(snapshotPath(config.backend, head.snapshotRef), storage.url).pathname;

  await fixture.startDaemon();
  await adoptFixtureRoot(agent);
  const a = await fixture.connect(sessionDir);
  assert.notEqual((await a.start()).sessionFile, activeFile);
  if (reload) assert.equal((await b.command("/test-sync-reload", () => false)).disposition, "handled");
  const daemon = await findDaemon(agent);
  assert.ok(daemon);
  const { clients } = JSON.parse(await fs.readFile(path.join(daemon.paths.directory, "clients.json"), "utf8")) as {
    clients: Pick<ClientFacts, "pid" | "sessionFile">[];
  };
  assert.ok(
    clients.some(({ pid }) => pid === a.child.pid),
    "A must attach before the pull",
  );
  const attachedB = clients.find(({ pid }) => pid === b.child.pid);
  if (reload) assert.equal(attachedB?.sessionFile, activeFile, "Reload must publish B's open file to the daemon");
  else assert.equal(attachedB, undefined, "Cold B must not be a daemon client");
  const activeLocal = await fs.readFile(activeFile, "utf8");
  assert.notEqual(activeLocal, activeRemote, "The remote snapshot must propose a change to B's session");
  return { a, b, activeFile, activeLocal, inactiveFile, inactiveRemote, remotePath };
}

describe.each(cases)("real Pi RPC: $name", (scenario) => {
  let fixture: RpcFixture;
  let owner: Awaited<ReturnType<typeof startObservableRpcOwner>>;
  let prepared: Awaited<ReturnType<typeof preparePull>>;

  beforeEach(async (context) => {
    fixture = await createRpcFixture(context, path.resolve("packages/pi-sync"), async (agent) => {
      owner = await startObservableRpcOwner(agent, context.signal);
      return () => owner.stop();
    });
    prepared = await fixture.prepare(() => preparePull(fixture, scenario));
  });

  test("forced pull preserves B's session and applies any inactive session", async () => {
    const { a, b, activeFile, activeLocal, inactiveFile, inactiveRemote, remotePath } = prepared;
    const storageFrom = fixture.storage.requests.length;
    const wireFrom = (await owner.inspect()).length;
    assert.equal((await a.command("/sync pull --force --yes", () => false)).disposition, "handled");
    const wire = (await owner.inspect()).slice(wireFrom);
    const submitted = wire.find(({ method, operation }) => method === "submit" && operation === "pull");
    assert.ok(submitted?.id, "A must submit a real daemon pull");
    const terminal = wire.find(
      ({ job }) => job && job.id === submitted.id && job.phase !== "queued" && job.phase !== "running",
    );
    assert.deepEqual(terminal?.job, { id: submitted.id, phase: "done", result: "applied" });

    const reads = fixture.storage.requests.slice(storageFrom);
    assert.ok(
      reads.some(({ method, path }) => method === "GET" && path === remotePath),
      "Pull must fetch the snapshot",
    );
    assert.ok(
      reads.every(({ method }) => method === "GET" || method === "PROPFIND"),
      "Pull must not publish writes",
    );
    assert.equal(fixture.requests.length, 0, "No inference requests");
    const state = await b.call({ type: "get_state" });
    assert.equal(state.sessionId, "existing");
    assert.equal(state.sessionFile, activeFile, "B must still have the same session open");
    if (!scenario.reload) assert.equal(b.sessionStarts, 1, "Cold B must not reload during the pull");
    if (inactiveRemote !== undefined) assert.equal(await fs.readFile(inactiveFile, "utf8"), inactiveRemote);
    assert.equal(await fs.readFile(activeFile, "utf8"), activeLocal, "Forced pull replaced B's live session");
  });

  if (!scenario.reload && scenario.includeInactive) {
    test("a confirmed new session hands protection over to B's new file", async () => {
      const { a, b, activeFile, activeLocal } = prepared;
      assert.equal((await b.call({ type: "new_session" })).cancelled, false);
      const next = (await b.call({ type: "get_state" })).sessionFile;
      assert.equal(typeof next, "string");
      assert.notEqual(next, activeFile);
      assert.equal((await a.command("/sync pull --force --yes", () => false)).disposition, "handled");
      assert.notEqual(await fs.readFile(activeFile, "utf8"), activeLocal);
      assert.match(await fs.readFile(activeFile, "utf8"), /Remote active title/u);
    });
  }
});
