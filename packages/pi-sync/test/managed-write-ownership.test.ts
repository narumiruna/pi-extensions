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

test("Pull refuses a managed file write until the other Pi exits", async () => {
  await writer.command("/sync pull --force --yes", () => false);
  assert.ok(
    writer.records.some(
      ({ method, message }) =>
        method === "notify" && /Another Pi process uses this agent directory/u.test(String(message)),
    ),
  );
  assert.equal(await fs.readFile(target, "utf8"), "new local edit\n");
  await peer.close();
  await writer.command("/sync pull --force --yes", () => false);
  assert.equal(await fs.readFile(target, "utf8"), original);
  assert.equal(fixture.requests.length, 0);
});
