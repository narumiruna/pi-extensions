import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, vi } from "vitest";
import type { EngineContext, ReviewRequest } from "../src/engine/host.js";
import { readStateForConfig } from "../src/engine/state/sync-state-store.js";
import { showConflicts } from "../src/engine/sync/conflict-review.js";
import { pull, syncBoth } from "../src/engine/sync/sync-mutations.js";
import { history } from "../src/engine/sync/sync-queries.js";
import { withEngineFixtureHost } from "./engine-host.js";
import { withTempHome } from "./helpers.js";
import { createMergeFixture, mergeOptions } from "./merged-sync-fixture.js";
import { fixture as partialFixture, publish } from "./partial-sync-fixture.js";

test("a projected Pull review reports progress and requires exactly true to authorize changes", () =>
  withTempHome(async (root) => {
    const f = await createMergeFixture(root);
    const payload = "private remote instructions\n";
    await f.remoteEdit("AGENTS.md", payload);
    const before = await readStateForConfig(f.config);
    const progress: unknown[] = [];
    const requests: ReviewRequest[] = [];
    const onCommit = vi.fn();
    const result = await withEngineFixtureHost(
      () => pull(f.ctx, { ...mergeOptions, yes: false, onCommit }, () => f.backend),
      {
        status: (_ctx, value, presentation) => progress.push([value, presentation]),
        review: async (_ctx, request) => {
          requests.push(request);
          return "yes" as unknown as boolean;
        },
      },
    );
    assert.equal(result, "cancelled");
    assert.equal(onCommit.mock.calls.length, 0);
    assert.deepEqual(progress, [
      ["pulling home", { activity: "pulling" }],
      [undefined, undefined],
    ]);
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.ok(request?.kind === "pull");
    assert.deepEqual(request.changes, [{ path: "AGENTS.md", action: "Update" }]);
    const encoded = JSON.stringify(request);
    assert.doesNotMatch(encoded, /contentBase64|private remote instructions|accessKeyId|secretAccessKey|revision/u);
    assert.ok(!encoded.includes(Buffer.from(payload).toString("base64")));
    assert.equal(await readFile(join(root, "AGENTS.md"), "utf8"), "original instructions\n");
    assert.deepEqual(await readStateForConfig(f.config), before);
  }));

test("History strips backend metadata and rejects a rollback index not offered to RPC", () =>
  withTempHome(async (root) => {
    const f = await createMergeFixture(root);
    f.backend.listHistory = async () => [{ ...f.baseHead, credential: "not for review" }];
    const writes = vi.fn(async () => true);
    const offered: boolean[] = [];
    await withEngineFixtureHost(
      () => history({ ...(f.ctx as EngineContext), mode: "rpc" }, mergeOptions, () => f.backend, undefined, writes),
      {
        history: async (_ctx, request) => {
          offered.push(request.previewRollback);
          assert.equal(request.snapshots.length, 1);
          assert.doesNotMatch(JSON.stringify(request), /credential|revision|selection/u);
          return 0;
        },
        review: async () => assert.fail("No rollback review was offered."),
      },
    );
    assert.deepEqual(offered, [false]);
    assert.equal(writes.mock.calls.length, 0);
    assert.deepEqual(await f.backend.readHead(), f.baseHead);
  }));

test("conflict group selection discloses only display paths and rejects invalid replies", () =>
  withTempHome(async (root) => {
    const f = await partialFixture(root);
    await writeFile(join(root, "AGENTS.md"), "LOCAL\nb\nc\n");
    await publish(f, { "AGENTS.md": "REMOTE\nb\nc\n" });
    await syncBoth(f.context.ctx, mergeOptions, () => f.backend);
    const state = await readStateForConfig(f.config);
    const head = await f.backend.readHead();
    const choices: unknown[] = [];
    await withEngineFixtureHost(() => showConflicts(f.context.ctx, mergeOptions, () => f.backend), {
      chooseConflict: async (_ctx, groups) => {
        choices.push(groups);
        return -1;
      },
      review: async () => assert.fail("A rejected choice must not open private evidence."),
      resolveConflict: async () => assert.fail("A rejected choice must not open resolution."),
    });
    assert.deepEqual(choices, [[{ count: 1, paths: ["AGENTS.md"] }]]);
    assert.deepEqual(await readStateForConfig(f.config), state);
    assert.deepEqual(await f.backend.readHead(), head);
  }));
