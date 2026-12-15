import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { GitSyncBackend } from "../src/engine/backends/git/git-backend.js";
import { runGit } from "../src/engine/backends/git/git-runner.js";
import { parseGitTree } from "../src/engine/backends/git/git-storage.js";
import { loadConfig } from "../src/engine/settings/config.js";
import { readStateForConfig } from "../src/engine/state/sync-state-store.js";
import { push } from "../src/engine/sync/sync-mutations.js";
import { fileHashMap } from "../src/engine/sync/sync-state.js";
import { gitConfig } from "./git-test-helpers.js";
import { snapshot, withTempHome } from "./helpers.js";
import { mergeOptions } from "./merge-options.js";

const object = "a".repeat(40);
const header = `100644 blob ${object}\t`;
const files = [
  { label: "U+2028", path: "skills/a\u2028b", content: Buffer.from("x") },
  { label: "U+2029", path: "skills/a\u2029b", content: Buffer.from("y") },
];

test.each(files)("Git tree parsing preserves $label and ordinary Unicode in separate NUL records", (file) => {
  const paths = [file.path, "skills/日本語-🧪"];
  const output = Buffer.from(paths.map((name) => `${header}${name}\0`).join(""));
  assert.deepEqual(
    parseGitTree(output),
    paths.map((name) => ({ mode: "100644", type: "blob", object, path: name })),
  );
});

test("Git tree parsing still rejects malformed framing, headers and control characters", () => {
  for (const row of [
    `${header}\0`,
    `${header}path`,
    `10064 blob ${object}\tpath\0`,
    `100644 tag ${object}\tpath\0`,
    `100644 blob ${object.slice(1)}\tpath\0`,
    `100644 blob ${object} path\0`,
    ...["\t", "\r", "\n", "\u001b", "\u007f", "\u0085"].map((control) => `${header}a${control}b\0`),
  ]) {
    assert.throws(
      () => parseGitTree(Buffer.from(row)),
      /Git publication tree response is malformed/u,
      JSON.stringify(row),
    );
  }
});

async function gitFixture(agentDir: string) {
  const root = path.dirname(agentDir);
  const remote = path.join(root, "remote.git");
  await runGit(["-c", "init.templateDir=", "init", "--bare", "--object-format=sha1", remote]);
  const config = gitConfig(remote);
  config.destination.directory = "pi-sync/default";
  const { branch, directory } = config.destination;
  const ref = `refs/heads/${branch}`;
  const backend = (cache: string) =>
    new GitSyncBackend(config, { cacheRoot: path.join(root, cache), allowLocalRemotes: true });
  const branchTip = async () => (await runGit(["rev-parse", ref], { gitDir: remote })).stdout.toString().trim();
  const readFresh = async () => {
    const original = await branchTip();
    const reader = backend("fresh-cache");
    const head = await reader.readHead();
    assert.ok(head);
    assert.equal(head.snapshotRef, original);
    const stored = await reader.readSnapshot(original);
    assert.equal(await branchTip(), original);
    return { head, stored };
  };
  return { remote, ref, branch, directory, backend, readFresh };
}

test("Git reads an existing publication with both Unicode separators without rewriting its branch", () =>
  withTempHome(async (agentDir) => {
    const { remote, ref, directory, readFresh } = await gitFixture(agentDir);
    const expected = snapshot(files);
    const manifest = JSON.stringify({
      version: 2,
      snapshotVersion: expected.version,
      snapshotId: expected.id,
      createdAt: expected.createdAt,
      machine: expected.machine,
      profile: expected.profile,
      syncSessions: false,
      files: expected.files.map(({ path, sha256, contentBase64 }) => ({
        path,
        sha256,
        size: Buffer.byteLength(contentBase64, "base64"),
      })),
    });
    // Seed the old layout directly, without invoking Pi Sync's writer or its post-push verification.
    const inline = (name: string, value: string) =>
      `M 100644 inline ${directory}/${name}\ndata ${Buffer.byteLength(value)}\n${value}`;
    await runGit(["fast-import", "--quiet"], {
      gitDir: remote,
      input: [
        `commit ${ref}`,
        "committer pi-sync <pi-sync@localhost> 1767225600 +0000",
        "data 4\ntest",
        inline("manifest.json", manifest),
        ...files.map((file) => inline(`files/${file.path}`, file.content.toString())),
        "",
      ].join("\n"),
    });
    assert.deepEqual((await readFresh()).stored, expected);
  }));

test.each(files)("engine Push verifies $label and a fresh Git backend reads the same commit and bytes", (file) =>
  withTempHome(async (agentDir) => {
    const { branch, directory, backend, readFresh } = await gitFixture(agentDir);
    mkdirSync(path.join(agentDir, "skills"), { recursive: true });
    writeFileSync(path.join(agentDir, file.path), file.content);
    writeFileSync(
      path.join(agentDir, "pi-sync.json"),
      JSON.stringify({
        version: 10,
        activeSyncSetup: "default",
        onSwitch: "ask-before-pull",
        storageConnections: { test: { type: "git", remote: "https://example.invalid/test.git" } },
        syncSetups: {
          default: {
            storage: { connection: "test", branch, path: directory },
            sync: { onStartup: "off", onShutdown: "off", include: ["skills"] },
          },
        },
      }),
    );
    const { ctx } = createMockContext({ hasUI: true, mode: "rpc" });
    const writer = backend("writer-cache");
    assert.equal(await push(ctx, mergeOptions, undefined, () => writer), "applied");
    const { head, stored } = await readFresh();
    const expected = snapshot([file]);
    assert.deepEqual(stored.files, expected.files);
    assert.deepEqual(readFileSync(path.join(agentDir, file.path)), file.content);
    const state = await readStateForConfig(await loadConfig());
    assert.equal(state.lastRemoteRevision, head.revision);
    assert.equal(state.lastAppliedSnapshot, stored.id);
    assert.deepEqual(state.lastFileHashes, fileHashMap(expected));
  }),
);
