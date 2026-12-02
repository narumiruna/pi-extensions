import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { findDaemon } from "@narumitw/pi-sync-daemon";
import { beforeEach, test } from "vitest";
import { createRpcFixture, type RpcFixture } from "./daemon-rpc-fixture.js";
import type { SyncRpc } from "./daemon-rpc-helpers.js";
import { startObservableRpcOwner } from "./daemon-rpc-owner.js";
import { adoptFixtureRoot } from "./daemon-test-helpers.js";

const tool = "pi_sync_debug";
const messages = (request: Record<string, unknown>) => request.messages as { role: string; content?: string }[];
const definitions = (request: Record<string, unknown>) => request.tools as { function: { name: string } }[];
const lastToolText = (fixture: RpcFixture) => {
  const last = fixture.requests.at(-1);
  return last && messages(last).findLast(({ role }) => role === "tool")?.content;
};
let fixture: RpcFixture;
let daemon: Awaited<ReturnType<typeof startObservableRpcOwner>>;
let client: SyncRpc;
let original: string;
let settingsFile: string;
let fromWire: number;

beforeEach(async (context) => {
  fixture = await createRpcFixture(
    context,
    path.resolve("packages/pi-sync"),
    async (agent) => {
      daemon = await startObservableRpcOwner(agent, context.signal);
      return () => daemon.stop();
    },
    {
      tools: `read,edit,${tool}`,
      callTool: (request) =>
        definitions(request)?.some(({ function: definition }) => definition.name === tool) &&
        messages(request).at(-1)?.role === "user"
          ? { name: tool, arguments: { action: "latest" } }
          : undefined,
    },
  );
  await fixture.prepare(async () => {
    settingsFile = path.join(fixture.agent, "pi-sync.json");
    original = JSON.stringify({ ...JSON.parse(await fs.readFile(settingsFile, "utf8")), debug: true });
    await fs.writeFile(settingsFile, original);
    await fixture.startDaemon();
    await adoptFixtureRoot(fixture.agent);
    fromWire = (await daemon.inspect()).length;
    await daemon.dropBootstrapReply();
    client = await fixture.connect();
    await client.start();
  });
});

test("packaged Pi settles without a retired client, explains reattachment, and recovers through reload", async () => {
  const instance = (await findDaemon(fixture.agent))?.identity.instance;
  assert.ok(instance);
  const boot = await daemon.inspect();
  assert.ok(
    boot.some(({ bootstrapReplyDropped }) => bootstrapReplyDropped),
    JSON.stringify(boot),
  );
  await client.prompt("Check the retired session.");
  assert.deepEqual(
    client.records.filter(({ type }) => type === "extension_error"),
    [],
  );
  assert.match(lastToolText(fixture) ?? "", /session binding is unavailable.*\/reload/u);
  const rejected = client.records.length;
  await client.command("/sync daemon status", () => assert.fail("unexpected confirmation"));
  assert.ok(
    client.records
      .slice(rejected)
      .some(
        ({ type, method, message, notifyType }) =>
          type === "extension_ui_request" &&
          method === "notify" &&
          notifyType === "error" &&
          /session binding is unavailable.*\/reload/u.test(String(message)),
      ),
  );
  assert.deepEqual(
    client.records.filter(({ type }) => type === "extension_error"),
    [],
  );
  assert.equal(await fs.readFile(settingsFile, "utf8"), original);
  assert.equal(fixture.storage.requests.length, 0);
  assert.equal((await daemon.inspect()).slice(fromWire).filter(({ method }) => method === "submit").length, 0);

  const from = client.records.length;
  const requestCount = fixture.requests.length;
  await client.command("/test-sync-reload", () => assert.fail("unexpected confirmation"));
  const reattached = await daemon.inspect();
  const attachments = reattached.slice(fromWire).filter(({ method }) => method === "attach");
  assert.equal(attachments.length, 2);
  assert.ok(attachments[0]?.facts?.generation && attachments[1]?.facts?.generation);
  assert.notEqual(attachments[0].facts.generation, attachments[1].facts.generation);
  const turn = reattached.length;
  await client.prompt("Check the reattached session.");
  assert.deepEqual(JSON.parse(lastToolText(fixture) ?? "null"), { kind: "no-record" });
  const updates = (await daemon.inspect()).slice(turn).filter(({ method }) => method === "update");
  assert.equal(updates[0]?.facts?.idle, false);
  assert.equal(updates.at(-1)?.facts?.idle, true);
  await client.command("/sync daemon status", () => assert.fail("unexpected confirmation"));
  assert.ok(
    client.records
      .slice(from)
      .some(
        ({ type, method, message }) =>
          type === "extension_ui_request" &&
          method === "notify" &&
          typeof message === "string" &&
          message.startsWith(`pi-sync-daemon: connected\nPID: ${daemon.pid}\nInstance: ${instance}`),
      ),
  );
  assert.deepEqual(
    client.records.slice(from).filter(({ type, notifyType }) => type === "extension_error" || notifyType === "error"),
    [],
  );
  assert.deepEqual(definitions(fixture.requests[requestCount]), definitions(fixture.requests[0]));
  assert.equal((await findDaemon(fixture.agent))?.identity.instance, instance);
  const calls = (await daemon.inspect()).slice(fromWire);
  assert.equal(calls.filter(({ method }) => method === "attach").length, 2);
  assert.equal(calls.filter(({ method }) => method === "startup.bootstrap").length, 2);
  assert.equal(calls.filter(({ method }) => method === "submit").length, 0);
  assert.equal(fixture.storage.requests.length, 0);
  assert.equal(await fs.readFile(settingsFile, "utf8"), original);
});
