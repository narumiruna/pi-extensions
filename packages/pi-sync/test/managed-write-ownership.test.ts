import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { beforeEach, test } from "vitest";
import { createSessionPresence } from "../src/runtime/session-presence.js";
import type { SyncRpc } from "./pi-rpc-client.js";
import { createRpcFixture, type RpcFixture } from "./pi-rpc-fixture.js";

let fixture: RpcFixture;
let writer: SyncRpc;
let peer: SyncRpc;
let target: string;
let original: string;

beforeEach(async (context) => {
  fixture = await createRpcFixture(context, path.resolve("packages/pi-sync"));
  target = path.join(fixture.agent, "AGENTS.md");
  original = await fs.readFile(target, "utf8");
  writer = fixture.connect();
  await writer.start();
  await writer.command("/sync push --yes", () => false);
  assert.ok([...fixture.storage.resources.keys()].some((key) => key.includes("/snapshots/")));
  await fs.writeFile(target, "new local edit\n");
  peer = fixture.connect();
  await peer.start();
});

test("overlapping session transition blocks Pull before a backup; unrelated peers can stay open", async () => {
  const state = path.join(fixture.agent, "pi-sync");
  const pending = await createSessionPresence(fixture.agent);
  await pending.publish([], fixture.agent);
  const recordStart = writer.records.length;
  const requests = fixture.storage.requests.length;
  await writer.command("/sync pull --force --yes", () => false);
  const refusals = writer.records.slice(recordStart).filter(({ method }) => method === "notify");
  assert.equal(refusals.length, 1);
  assert.equal(refusals[0]?.notifyType, "error");
  const message = String(refusals[0]?.message);
  assert.match(message, /session transition protects.*retry.*in \/sync/u);
  assert.doesNotMatch(message, /Settings|\/sync diff|outcome is not verified|Local backup:/u);
  const reads = fixture.storage.requests.slice(requests);
  assert.ok(reads.length > 0);
  assert.ok(reads.every(({ method }) => method === "GET" || method === "PROPFIND"));
  await assert.rejects(fs.access(path.join(state, "backups")), { code: "ENOENT" });
  await assert.rejects(fs.access(path.join(state, "transactions")), { code: "ENOENT" });
  assert.equal(await fs.readFile(target, "utf8"), "new local edit\n");
  await pending.publish([], undefined);
  await writer.command("/sync pull --force --yes", () => false);
  assert.equal(await fs.readFile(target, "utf8"), original);
  await peer.call({ type: "get_state" });
  assert.equal((await fs.readdir(path.join(state, "backups"))).length, 1);
  assert.equal(fixture.requests.length, 0);
});
