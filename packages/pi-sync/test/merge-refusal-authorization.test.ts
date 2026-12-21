import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, vi } from "vitest";
import { publicationReceiptPath } from "../src/engine/state/sync-state-store.js";
import { localConfigPath } from "../src/settings/config-file.js";
import { readStateForConfig } from "../src/state/sync-state-store.js";
import { mergeJournalPath, readMergeJournal } from "../src/sync/merge-journal.js";
import { mergeSync } from "../src/sync/merged-sync.js";
import { syncBoth } from "../src/sync/sync-mutations.js";
import { agentContext, selectRemote } from "./agent-test-helpers.js";
import { mergeOptions } from "./merge-options.js";
import { recoveryFixture } from "./recovery-test-helpers.js";

const fixture = recoveryFixture();

for (const denied of ["automatic", "background", "no-ui", "print", "agent-off"] as const)
  test(`merge rejects refused-candidate retry with ${denied} authorization before backend initialization`, async () => {
    const { f, config } = fixture();
    const mock = agentContext(selectRemote, {
      hasUI: denied !== "no-ui",
      mode: denied === "print" ? "print" : "rpc",
    });
    if (denied === "agent-off") {
      const settings = JSON.parse(await fs.readFile(localConfigPath(), "utf8"));
      settings.syncSetups.home.sync.agentMode = false;
      await fs.writeFile(localConfigPath(), JSON.stringify(settings));
    }
    const state = await readStateForConfig(config);
    const backend = vi.fn(() => f.backend);
    const options = {
      ...mergeOptions,
      agentRetryRefusal: true,
      auto: denied === "automatic",
      ...(denied === "background" ? { background: { validate() {}, reserve: async () => {} } } : {}),
    };
    await assert.rejects(mergeSync(mock.ctx, options, backend), /requires foreground Autonomous sync in TUI or RPC/);
    assert.equal(backend.mock.calls.length, 0);
    assert.equal(mock.requests.length, 0);
    assert.deepEqual(await readStateForConfig(config), state);
  });

test("a retired model retry does not reconcile a pending journal", async () => {
  const { agentDir, f, config } = fixture();
  const mock = agentContext(selectRemote);
  await fs.writeFile(path.join(agentDir, "AGENTS.md"), "pending publication\n");
  f.backend.failNextPublicationAfterCommit = true;
  await assert.rejects(mergeSync(mock.ctx, mergeOptions, () => f.backend));
  const journal = await readMergeJournal(config);
  assert.ok(journal);
  const state = await readStateForConfig(config);
  const read = vi.spyOn(f.backend, "readHead");
  const publish = vi.spyOn(f.backend, "publishSnapshot");
  const retry = { ...mergeOptions, agentRetryRefusal: true };
  await assert.rejects(
    mergeSync(mock.ctx, retry, () => f.backend),
    /requires foreground Autonomous sync in TUI or RPC/,
  );
  const backend = vi.fn(() => f.backend);
  await assert.rejects(syncBoth(mock.ctx, retry, backend), /Enable Autonomous sync and use the foreground manager/);
  assert.equal(backend.mock.calls.length, 0);
  assert.equal(read.mock.calls.length, 0);
  assert.equal(publish.mock.calls.length, 0);
  assert.equal(mock.requests.length, 0);
  assert.deepEqual(await readMergeJournal(config), journal);
  assert.deepEqual(await readStateForConfig(config), state);
  assert.equal(await fs.readFile(path.join(agentDir, "AGENTS.md"), "utf8"), "pending publication\n");
});

test("retired retry cannot reconcile a pending publication receipt", async () => {
  const { agentDir, f, config } = fixture();
  const mock = agentContext(selectRemote);
  await fs.writeFile(path.join(agentDir, "AGENTS.md"), "pending publication\n");
  const publish = f.backend.publishSnapshot.bind(f.backend);
  vi.spyOn(f.backend, "publishSnapshot").mockImplementationOnce(async (snapshot, expected, options) => {
    await options?.prepareCommit?.();
    return publish(snapshot, expected, options);
  });
  f.backend.failNextPublicationAfterCommit = true;
  await assert.rejects(mergeSync(mock.ctx, mergeOptions, () => f.backend));
  const receipt = await fs.readFile(publicationReceiptPath(config));
  const journal = await readMergeJournal(config);
  assert.ok(journal);
  const retry = { ...mergeOptions, agentRetryRefusal: true };
  const backend = vi.fn(() => f.backend);
  await assert.rejects(syncBoth(mock.ctx, retry, backend), /Remote publication not verified/);
  assert.equal(backend.mock.calls.length, 0);
  assert.equal(mock.requests.length, 0);
  assert.deepEqual(await fs.readFile(publicationReceiptPath(config)), receipt);
  assert.deepEqual(await readMergeJournal(config), journal);
});

test("retired retry is rejected before bidirectional Sync reads a damaged journal", async () => {
  const { f, config } = fixture();
  const mock = agentContext(selectRemote);
  const backend = vi.fn(() => f.backend);
  const file = mergeJournalPath(config);
  await fs.writeFile(file, "{damaged");
  const retry = { ...mergeOptions, agentRetryRefusal: true };
  await assert.rejects(syncBoth(mock.ctx, retry, backend), /Enable Autonomous sync and use the foreground manager/);
  assert.equal(backend.mock.calls.length, 0);
  assert.equal(mock.requests.length, 0);
  assert.equal(await fs.readFile(file, "utf8"), "{damaged");
});
