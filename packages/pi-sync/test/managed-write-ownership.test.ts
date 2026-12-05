import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { beforeEach, test } from "vitest";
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

test("a peer blocks Pull before a backup or transaction is created", async () => {
  const state = path.join(fixture.agent, "pi-sync");
  const recordStart = writer.records.length;
  await writer.command("/sync pull --force --yes", () => false);
  const refusal = writer.records
    .slice(recordStart)
    .find(({ method, notifyType }) => method === "notify" && notifyType === "error");
  assert.match(String(refusal?.message), /Another Pi process uses this agent directory/u);
  assert.doesNotMatch(String(refusal?.message), /outcome is not verified|Local backup:/u);
  await assert.rejects(fs.access(path.join(state, "backups")), { code: "ENOENT" });
  await assert.rejects(fs.access(path.join(state, "transactions")), { code: "ENOENT" });
  assert.equal(await fs.readFile(target, "utf8"), "new local edit\n");
  await peer.close();
  await writer.command("/sync pull --force --yes", () => false);
  assert.equal(await fs.readFile(target, "utf8"), original);
  assert.equal(fixture.requests.length, 0);
});
