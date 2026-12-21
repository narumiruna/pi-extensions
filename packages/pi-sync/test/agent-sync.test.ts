import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "vitest";
import { mergeJournalIdentity, readMergeJournal } from "../src/engine/recovery/merge-journal.js";
import { loadConfig } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { readMergeAncestors, stageMergeBaseline } from "../src/engine/state/merge-baseline-store.js";
import { withStateDirectoryAccess } from "../src/engine/state/state-directory.js";
import { readStateForConfig, statePathForConfig, syncStateFingerprint } from "../src/engine/state/sync-state-store.js";
import { isSyncDecisionRequiredError } from "../src/engine/sync/sync-decision.js";
import { syncBoth } from "../src/engine/sync/sync-mutations.js";
import { agentContext, selectRemote } from "./agent-test-helpers.js";
import { withTempHome } from "./helpers.js";
import { createMergeFixture, mergeOptions } from "./merged-sync-fixture.js";

for (const legacy of [false, true])
  test(`manual conflicts are reviewed without model work (legacy flags=${legacy})`, () =>
    withTempHome(async (root) => {
      const f = await createMergeFixture(root);
      const settings = JSON.parse(await fs.readFile(localConfigPath(), "utf8"));
      Object.assign(settings.syncSetups.home.sync, { agentMode: legacy, continuous: legacy });
      await fs.writeFile(localConfigPath(), JSON.stringify(settings));
      await fs.writeFile(path.join(root, "AGENTS.md"), "local\n");
      await f.remoteEdit("AGENTS.md", "remote\n");
      const config = await loadConfig();
      const before = await readStateForConfig(config);
      const head = await f.backend.readHead();
      const mock = agentContext(selectRemote);
      await assert.rejects(
        withStateDirectoryAccess(() => syncBoth(mock.ctx, mergeOptions, () => f.backend)),
        (error) => isSyncDecisionRequiredError(error) && error.decision.kind === "both-changed",
      );
      assert.equal(mock.requests.length, 0);
      assert.deepEqual(await f.backend.readHead(), head);
      assert.deepEqual(await readStateForConfig(config), before);
      assert.equal(await fs.readFile(path.join(root, "AGENTS.md"), "utf8"), "local\n");
      assert.equal(await readMergeJournal(config), undefined);
      await assert.rejects(fs.stat(path.join(root, "pi-sync/agent-resolver")), { code: "ENOENT" });
    }));

test("retired preferences preserve the existing baseline and journal identities", () =>
  withTempHome(async (root) => {
    const f = await createMergeFixture(root);
    const state = await readStateForConfig(f.config);
    await stageMergeBaseline(f.config, f.base, state);
    const file = path.join(`${statePathForConfig(f.config)}.ancestors`, `${syncStateFingerprint(state)}.json`);
    const bytes = await fs.readFile(file);
    const settings = JSON.parse(await fs.readFile(localConfigPath(), "utf8"));
    Object.assign(settings.syncSetups.home.sync, { agentMode: true, continuous: true });
    await fs.writeFile(localConfigPath(), JSON.stringify(settings));
    const config = await loadConfig();
    assert.equal(statePathForConfig(config), statePathForConfig(f.config));
    assert.equal(mergeJournalIdentity(config, f.backend.identity), mergeJournalIdentity(f.config, f.backend.identity));
    assert.deepEqual(
      await readMergeAncestors(config, state),
      f.base.files.filter((file) => file.path === "settings.json"),
    );
    assert.deepEqual(await fs.readFile(file), bytes);
  }));

for (const publish of [false, true])
  test(`manual merge does not read a model or commit a retired candidate (publish=${publish})`, () =>
    withTempHome(async (root) => {
      const f = await createMergeFixture(root);
      if (publish) await fs.writeFile(path.join(root, "AGENTS.md"), "new instructions\n");
      const ctx = new Proxy(f.ctx, {
        get(target, key) {
          if (key === "model" || key === "modelRegistry") assert.fail("Unexpected model access");
          return Reflect.get(target, key, target);
        },
      });
      const options = {
        ...mergeOptions,
        agentAcceptance: { commitCandidate: () => assert.fail("Unexpected candidate commit") },
      };
      assert.equal(await withStateDirectoryAccess(() => syncBoth(ctx, options, () => f.backend)), "applied");
      const head = await f.backend.readHead();
      assert.ok(head);
      assert.equal(head.snapshotId !== f.baseHead.snapshotId, publish);
    }));
