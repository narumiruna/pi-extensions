import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { beforeEach, test } from "vitest";
import type { LockFile } from "../src/engine/state/state-types.js";
import type { SyncRpc } from "./pi-rpc-client.js";
import { createRpcFixture, type RpcFixture } from "./pi-rpc-fixture.js";

const latest = "/dav/pi-sync/home/latest.json";
let fixture: RpcFixture;
let first: SyncRpc;
let second: SyncRpc;
let lock: string;

beforeEach(async (context) => {
  fixture = await createRpcFixture(context, path.resolve("packages/pi-sync"));
  lock = path.join(fixture.agent, "pi-sync", "lock");
  first = fixture.connect();
  await first.start();
  second = fixture.connect();
  await second.start();
  assert.notEqual(first.child.pid, second.child.pid);
});

function notices(client: SyncRpc, start = 0) {
  return client.records
    .slice(start)
    .filter(({ method }) => method === "notify")
    .map(({ message }) => message)
    .join("\n");
}

async function owner(): Promise<LockFile> {
  return JSON.parse(await fs.readFile(lock, "utf8"));
}

async function assertUnlocked() {
  await assert.rejects(fs.lstat(lock), { code: "ENOENT" });
  await assert.rejects(fs.lstat(`${lock}.guard`), { code: "ENOENT" });
}

async function stateFile() {
  const setups = path.join(fixture.agent, "pi-sync", "setups");
  const states = (await fs.readdir(setups)).filter((file) => file.endsWith(".state.json"));
  assert.equal(states.length, 1);
  return path.join(setups, states[0]);
}

async function assertPublishedOnce(client: SyncRpc) {
  assert.match(notices(client), /^Pushed /mu);
  assert.deepEqual(fixture.requests, []);
  const { requests, resources } = fixture.storage;
  assert.equal(requests.filter((request) => request.method === "PUT" && request.path === latest).length, 1);
  const pointer = resources.get(latest);
  assert.ok(pointer);
  const { snapshot } = JSON.parse(pointer.toString("utf8"));
  assert.equal(typeof snapshot, "string");
  const baseline = await fs.readFile(await stateFile(), "utf8");
  assert.equal(JSON.parse(baseline).lastAppliedSnapshot, snapshot);
  await assertUnlocked();
  return baseline;
}

// Gate the initial read or the conditional publication, not the WebDAV capability probes.
async function pausePush(client: SyncRpc, method: "GET" | "PUT") {
  const arrived = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const disconnected = Promise.withResolvers<void>();
  fixture.storage.options.beforeRequest = async (request, signal) => {
    if (request.method !== method || request.path !== latest) return;
    fixture.storage.options.beforeRequest = undefined;
    signal.addEventListener("abort", () => disconnected.resolve(), { once: true });
    arrived.resolve();
    await Promise.race([resume.promise, disconnected.promise]);
  };
  const completed = client.command("/sync push --yes", () => false);
  await Promise.race([
    arrived.promise,
    completed.then(() => assert.fail(`Push ended before ${method} latest: ${notices(client)}`)),
  ]);
  const held = await owner();
  assert.equal(held.pid, client.child.pid);
  assert.equal(held.command, "push");
  assert.ok((await fs.lstat(`${lock}.guard`)).isDirectory());
  return { completed, held, resume: resume.resolve, disconnected: disconnected.promise };
}

async function openPushReview() {
  const opened = Promise.withResolvers<string>();
  const stop = first.onRecord(({ method, id, title }) => {
    if (method === "confirm" && title === "Push pi settings?" && typeof id === "string") opened.resolve(id);
  });
  let settled = false;
  const completed = first.call({ type: "prompt", message: "/sync push" }, { deadline: false }).finally(() => {
    settled = true;
  });
  const id = await Promise.race([
    opened.promise,
    completed.then(() => assert.fail(`Push ended before review: ${notices(first)}`)),
  ]);
  stop();
  await assertUnlocked();
  return async () => {
    assert.equal(settled, false, "The original review must still be waiting for an answer");
    first.child.stdin?.write(`${JSON.stringify({ type: "extension_ui_response", id, confirmed: true })}\n`);
    assert.equal((await completed).disposition, "handled");
    assert.equal(first.records.filter(({ method }) => method === "confirm").length, 1);
    assert.doesNotMatch(notices(first), /^Pushed /mu);
  };
}

test("a peer can publish during Push confirmation; approving the old review cannot publish again", async () => {
  const approve = await openPushReview();
  const peer = await pausePush(second, "PUT");
  assert.equal(fixture.storage.resources.has(latest), false);
  peer.resume();
  await peer.completed;
  const accepted = await assertPublishedOnce(second);
  const start = fixture.storage.requests.length;
  await approve();
  assert.match(notices(first), /changed|stale|out of date/iu);
  assert.ok(fixture.storage.requests.slice(start).every(({ method }) => method === "GET" || method === "PROPFIND"));
  assert.equal(await assertPublishedOnce(second), accepted);
});

test("approval during the peer's conditional publication reports busy without queuing", async () => {
  const approve = await openPushReview();
  const peer = await pausePush(second, "PUT");
  const requests = fixture.storage.requests.length;
  await approve();
  assert.match(notices(first), /currently running|already running/iu);
  assert.deepEqual(await owner(), peer.held);
  assert.equal(fixture.storage.requests.length, requests);
  peer.resume();
  await peer.completed;
  await assertPublishedOnce(second);
});

test("direct Pull restores a selected file while a peer has its normal session open", async () => {
  const file = path.join(fixture.agent, "AGENTS.md");
  const original = await fs.readFile(file, "utf8");
  const { sessionFile } = await first.call({ type: "get_state" });
  assert.equal(typeof sessionFile, "string");
  await first.command("/sync push --yes", () => false);
  await assertPublishedOnce(first);
  await fs.writeFile(file, "Changed after Push.\n");
  await second.command("/sync pull --yes", () => false);
  assert.match(notices(second), /^Pulled /mu);
  assert.equal(await fs.readFile(file, "utf8"), original);
  assert.equal((await first.call({ type: "get_state" })).sessionFile, sessionFile);
  assert.equal((await fs.readdir(path.join(fixture.agent, "pi-sync", "backups"))).length, 1);
  await assertPublishedOnce(first);
});

async function crashFirst({ completed, held }: Pick<Awaited<ReturnType<typeof pausePush>>, "completed" | "held">) {
  assert.ok(first.child.kill("SIGKILL"));
  await assert.rejects(completed, /Pi exited/u);
  await first.exited;
  assert.deepEqual(await owner(), held);
}

test("a crash after sending the publication leaves evidence that forbids retry against the old head", async () => {
  await first.command("/sync push --yes", () => false);
  const accepted = await assertPublishedOnce(first);
  const state = await stateFile();
  const oldHead = fixture.storage.resources.get(latest);
  await fs.writeFile(path.join(fixture.agent, "AGENTS.md"), "Unverified upload.\n");
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  fixture.storage.options.beforeStore = async (resource) => {
    if (resource !== latest) return;
    received.resolve();
    await release.promise;
  };
  const completed = first.command("/sync push --yes", () => false);
  await Promise.race([received.promise, completed.then(() => assert.fail(notices(first)))]);
  const receipt = await fs.readFile(`${state}.publication.json`, "utf8");
  await crashFirst({ completed, held: await owner() });
  await fs.utimes(`${lock}.guard`, new Date(0), new Date(0));

  for (const command of ["/sync push --yes", "/sync sync"]) {
    const start = second.records.length;
    const requestStart = fixture.storage.requests.length;
    await second.command(command, () => false);
    assert.match(notices(second, start), /Remote publication not verified/u);
    const requests = fixture.storage.requests.slice(requestStart);
    assert.ok(requests.every(({ method }) => method === "GET"));
    if (command === "/sync sync") assert.ok(requests.some((request) => request.path === latest));
    assert.deepEqual(fixture.storage.resources.get(latest), oldHead);
    assert.equal(await fs.readFile(state, "utf8"), accepted);
    assert.equal(await fs.readFile(`${state}.publication.json`, "utf8"), receipt);
    await assertUnlocked();
  }
  const start = fixture.storage.requests.length;
  release.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  const delivered = fixture.storage.resources.get(latest);
  assert.ok(delivered);
  assert.equal(JSON.parse(delivered.toString()).snapshot, JSON.parse(receipt).snapshotId);
  await second.command("/sync sync", () => false);
  assert.match(notices(second), /Verified the interrupted publication/u);
  await assert.rejects(fs.access(`${state}.publication.json`), { code: "ENOENT" });
  assert.equal(await fs.readFile(state, "utf8"), accepted);
  assert.ok(fixture.storage.requests.slice(start).every(({ method }) => method === "GET"));
  await assertUnlocked();
});

for (const interruption of ["reload", "crash"]) {
  test(`a ${interruption} during the first Push read allows a safe peer retry`, async () => {
    const interrupted = await pausePush(first, "GET");
    if (interruption === "crash") await crashFirst(interrupted);
    await second.command("/sync push --yes", () => false);
    assert.deepEqual(await owner(), interrupted.held);
    if (interruption === "crash") {
      assert.match(notices(second), /lock guard expires/iu);
      // Simulate guard expiry only after the actual owner has exited. Leave its lock intact.
      await fs.utimes(`${lock}.guard`, new Date(0), new Date(0));
    } else {
      assert.match(notices(second), /currently running|already running/iu);
      await Promise.all([first.call({ type: "prompt", message: "/test-sync-reload" }), interrupted.completed]);
      await assertUnlocked();
    }
    await interrupted.disconnected;
    assert.deepEqual(
      fixture.storage.requests.map(({ method }) => method),
      ["GET"],
    );
    assert.equal(fixture.storage.resources.has(latest), false);
    const retry = await pausePush(second, "PUT");
    assert.notEqual(retry.held.id, interrupted.held.id);
    retry.resume();
    await retry.completed;
    await assertPublishedOnce(second);
  });
}
