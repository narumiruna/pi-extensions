import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { beforeEach, test } from "vitest";
import { snapshotPath, WebDavSyncBackend } from "../src/engine/backends/webdav/webdav-backend.js";
import { configFromSettings } from "../src/engine/settings/config.js";
import { validateSettingsDocument } from "../src/engine/settings/settings-validation.js";
import { snapshot, v3WebDavSettings } from "./helpers.js";
import { createRpcFixture, type RpcFixture } from "./pi-rpc-fixture.js";

const timestamp = "2026-01-01T00:00:00.000Z";

function session(cwd: string, id: string, name?: string) {
  const header = `${JSON.stringify({ type: "session", version: 3, id, cwd, timestamp })}\n`;
  return name === undefined
    ? header
    : `${header}${JSON.stringify({ type: "session_info", id: "abc12345", parentId: null, name, timestamp })}\n`;
}

async function prepare(fixture: RpcFixture) {
  const { agent, cwd, storage } = fixture;
  const settingsFile = path.join(agent, "pi-sync.json");
  const directory = path.join(path.dirname(agent), "sessions");
  const activeFile = path.join(directory, "active.jsonl");
  const inactiveFile = path.join(directory, "inactive.jsonl");
  await fs.unlink(settingsFile);
  await fs.mkdir(directory);
  await fs.writeFile(activeFile, session(cwd, "active"));
  await fs.writeFile(inactiveFile, session(cwd, "inactive"));
  const other = fixture.connect({ directory, file: activeFile });
  assert.equal((await other.start()).sessionFile, activeFile);
  assert.equal(storage.requests.length, 0, "Opening an unconfigured session does not contact storage");
  const activeLocal = await fs.readFile(activeFile, "utf8");
  const activeRemote = session(cwd, "active", "Remote active title");
  const inactiveRemote = session(cwd, "inactive", "Remote inactive title");
  const files = [
    { path: "sessions/active.jsonl", content: Buffer.from(activeRemote) },
    { path: "sessions/inactive.jsonl", content: Buffer.from(inactiveRemote) },
  ];
  const settings = v3WebDavSettings({ include: ["sessions"] });
  settings.storageConnections.dav.url = storage.url;
  await fs.writeFile(settingsFile, JSON.stringify(settings), { mode: 0o600 });
  const config = configFromSettings(validateSettingsDocument(settings));
  assert.equal(config.backend.type, "webdav");
  const { head } = await new WebDavSyncBackend(config.backend).publishSnapshot(
    { ...snapshot(files), profile: config.snapshotIdentity, selection: { version: 1, include: ["sessions"] } },
    { kind: "missing" },
  );
  const pulling = fixture.connect({ directory });
  assert.notEqual((await pulling.start()).sessionFile, activeFile);
  return {
    pulling,
    other,
    activeFile,
    activeLocal,
    activeRemote,
    inactiveFile,
    inactiveRemote,
    remotePath: new URL(snapshotPath(config.backend, head.snapshotRef), storage.url).pathname,
  };
}

function assertApplied(pulling: Awaited<ReturnType<typeof prepare>>["pulling"]) {
  const notices = pulling.records.filter(({ method }) => method === "notify");
  assert.ok(
    notices.some(({ message }) => typeof message === "string" && /^Pulled /u.test(message)),
    JSON.stringify(notices),
  );
}

let fixture: RpcFixture;
let prepared: Awaited<ReturnType<typeof prepare>>;
beforeEach(async (context) => {
  fixture = await createRpcFixture(context, path.resolve("packages/pi-sync"));
  prepared = await fixture.prepare(() => prepare(fixture));
});

for (const approve of [false, true]) {
  test(`manager Force pull ${approve ? "applies" : "cancels"} with another Pi open and preserves its active session`, async () => {
    const { pulling, other, activeFile, activeLocal, inactiveFile, inactiveRemote } = prepared;
    const inactiveLocal = await fs.readFile(inactiveFile, "utf8");
    const localOnly = path.join(path.dirname(activeFile), "local-only.jsonl");
    await fs.writeFile(localOnly, session(fixture.cwd, "local-only"));
    const choices = ["Pull from remote", "Force pull…", approve ? "Yes, apply reviewed transfer" : "No, cancel"];
    const dialogs: string[][] = [];
    const stop = pulling.onRecord(({ method, id, options }) => {
      if (method !== "select" || !Array.isArray(options)) return;
      const value = choices[dialogs.length];
      dialogs.push(options);
      const response = value && options.includes(value) ? { value } : { cancelled: true };
      pulling.child.stdin?.write(`${JSON.stringify({ type: "extension_ui_response", id, ...response })}\n`);
    });
    try {
      await pulling.command("/sync", () => assert.fail("Unexpected additional confirmation."));
    } finally {
      stop();
    }
    for (const [index, label] of choices.entries()) assert.ok(dialogs[index]?.includes(label), label);
    assert.equal((await other.call({ type: "get_state" })).sessionFile, activeFile);
    assert.equal(await fs.readFile(activeFile, "utf8"), activeLocal);
    const backups = path.join(fixture.agent, "pi-sync", "backups");
    if (approve) {
      assertApplied(pulling);
      assert.equal(dialogs.length, choices.length);
      assert.equal(await fs.readFile(inactiveFile, "utf8"), inactiveRemote);
      await assert.rejects(fs.access(localOnly), { code: "ENOENT" });
      assert.equal((await fs.readdir(backups)).length, 1);
    } else {
      assert.equal(await fs.readFile(inactiveFile, "utf8"), inactiveLocal);
      assert.equal(await fs.readFile(localOnly, "utf8"), session(fixture.cwd, "local-only"));
      await assert.rejects(fs.access(backups), { code: "ENOENT" });
    }
    assert.deepEqual(fixture.requests, []);
  });
}

test("direct forced Pull replaces inactive sessions but preserves the peer's active session", async () => {
  const { pulling, other, activeFile, activeLocal, inactiveFile, inactiveRemote } = prepared;
  assert.equal((await pulling.command("/sync pull --force --yes", () => false)).disposition, "handled");
  assertApplied(pulling);
  assert.equal((await other.call({ type: "get_state" })).sessionFile, activeFile);
  assert.equal(await fs.readFile(activeFile, "utf8"), activeLocal);
  assert.equal(await fs.readFile(inactiveFile, "utf8"), inactiveRemote);
  const setups = path.join(fixture.agent, "pi-sync", "setups");
  const states = (await fs.readdir(setups)).filter((name) => name.endsWith(".state.json"));
  assert.equal(states.length, 1);
  const state = JSON.parse(await fs.readFile(path.join(setups, states[0]), "utf8"));
  assert.equal(state.lastFileHashes["sessions/active.jsonl"], createHash("sha256").update(activeLocal).digest("hex"));
  assert.equal(
    state.lastFileHashes["sessions/inactive.jsonl"],
    createHash("sha256").update(inactiveRemote).digest("hex"),
  );
  assert.deepEqual(fixture.requests, []);
});

test("an ordinary Pi exit lets a peer Pull update the formerly open session", async () => {
  const { pulling, other, activeFile, activeRemote, inactiveFile, inactiveRemote, remotePath } = prepared;
  await other.close();
  const requestStart = fixture.storage.requests.length;
  assert.equal((await pulling.command("/sync pull --force --yes", () => false)).disposition, "handled");
  assertApplied(pulling);
  const reads = fixture.storage.requests.slice(requestStart);
  assert.ok(reads.some(({ method, path }) => method === "GET" && path === remotePath));
  assert.ok(reads.every(({ method }) => method === "GET" || method === "PROPFIND"));
  assert.equal(await fs.readFile(activeFile, "utf8"), activeRemote);
  assert.equal(await fs.readFile(inactiveFile, "utf8"), inactiveRemote);
});
