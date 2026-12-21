import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "vitest";
import { loadConfig, loadPartialConfig } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { readLocalConfigObject, updateLocalConfig } from "../src/engine/settings/settings-store.js";
import { showAddGitStorageProfile, showAddGitTarget, showEditGitTarget, showGitSetup } from "../src/ui/setup/git-ui.js";
import { showStorageConnections } from "../src/ui/storage-connections-ui.js";
import { v3S3Settings, withTempHome } from "./helpers.js";
import { createMockContext } from "./setup-test-context.js";

for (const remote of [
  "git@github.com:owner-a/pi-sync.git",
  "git@github.com:owner-b/another-repo.git",
  "ssh://git@github.com/owner-a/pi-sync.git",
  "https://github.com/owner-a/pi-sync.git",
]) {
  test(`storage connection review preserves the exact Git repository ${remote}`, async () => {
    await withTempHome(async (agentDir) => {
      mkdirSync(agentDir, { recursive: true });
      const settings = v3S3Settings();
      Object.assign(settings.storageConnections, { git: { type: "git", remote } });
      const before = JSON.stringify(settings);
      writeFileSync(localConfigPath(), before, { mode: 0o600 });
      const choices = ["git", "Back"];
      const reviews: string[] = [];
      const { ctx, notifications } = createMockContext({
        hasUI: true,
        mode: "rpc",
        select: async (title: string) => {
          reviews.push(title);
          return choices.shift();
        },
      });
      await showStorageConnections(ctx);
      assert.ok(reviews.some((review) => review.includes(`Endpoint: ${remote}`)));
      assert.deepEqual(notifications, []);
      assert.equal(readFileSync(localConfigPath(), "utf8"), before);
    });
  });
}

test("first Git setup writes the exact version 10 connection and setup shapes", async () => {
  await withTempHome(async (agentDir) => {
    mkdirSync(agentDir, { recursive: true });
    const inputs = ["git@github.com:user/pi-sync.git", "pi-sync/home", "pi-sync/home"];
    const choices = ["Recommended Pi settings", "Save setup"];
    const { ctx, notifications } = createMockContext({
      hasUI: true,
      mode: "tui",
      input: async () => inputs.shift(),
      select: async () => choices.shift(),
    });
    assert.equal(await showGitSetup(ctx, "home"), true);
    const raw = await readLocalConfigObject();
    assert.deepEqual(raw?.storageConnections.home, {
      type: "git",
      remote: "git@github.com:user/pi-sync.git",
    });
    assert.deepEqual(raw?.syncSetups.home.storage, {
      connection: "home",
      branch: "pi-sync/home",
      path: "pi-sync/home",
    });
    assert.equal(raw?.version, 10);
    assert.equal(raw.syncSetups.home.sync.onStartup, "off");
    assert.equal(raw.syncSetups.home.sync.onShutdown, "off");
    assert.doesNotMatch(JSON.stringify(raw), /password|secretAccessKey/u);
    assert.match(notifications.at(-1)?.message ?? "", /Saved Git sync setup/u);
  });
});

test("Git field correction keeps earlier remote and branch answers", async () => {
  await withTempHome(async () => {
    const inputs = [
      "not-a-remote",
      "git@github.com:owner/private.git",
      "bad..branch",
      "archive",
      "../escape",
      "backups/settings",
    ];
    const choices = ["Minimal settings", "Save setup"];
    const titles: string[] = [];
    const { ctx, notifications } = createMockContext({
      hasUI: true,
      mode: "tui",
      input: async (title: string) => {
        titles.push(title);
        return inputs.shift();
      },
      select: async () => choices.shift(),
    });
    assert.equal(await showGitSetup(ctx, "home"), true);
    const config = await loadConfig();
    assert.equal(config.backend.type, "git");
    if (config.backend.type !== "git") return;
    assert.equal(config.backend.profile.remote, "git@github.com:owner/private.git");
    assert.equal(config.backend.destination.branch, "archive");
    assert.equal(config.storagePath, "backups/settings");
    assert.equal(titles.length, 6);
    assert.equal(notifications.filter((item) => item.level === "warning").length, 3);
  });
});

test("Git connection reuse adds an independent setup with a reviewed path", async () => {
  await withTempHome(async (agentDir) => {
    mkdirSync(agentDir, { recursive: true });
    const settings = v3S3Settings();
    writeFileSync(localConfigPath(), JSON.stringify(settings), { mode: 0o600 });
    const connectionInputs = ["git", "https://github.com/user/pi-sync.git"];
    const connectionCtx = createMockContext({
      hasUI: true,
      mode: "tui",
      input: async () => connectionInputs.shift(),
      select: async () => "Add storage connection",
    });
    assert.equal(await showAddGitStorageProfile(connectionCtx.ctx), true);

    const setupInputs = ["pi-sync/work", "pi-sync/work"];
    const choices = ["Minimal settings", "Add sync setup"];
    const setupCtx = createMockContext({
      hasUI: true,
      mode: "tui",
      input: async () => setupInputs.shift(),
      select: async () => choices.shift(),
    });
    assert.equal(await showAddGitTarget(setupCtx.ctx, "work", "git"), true);
    const config = await loadConfig("work");
    assert.equal(config.connectionName, "git");
    assert.equal(config.storagePath, "pi-sync/work");
    assert.equal(config.onStartup, "off");
    assert.equal(config.onShutdown, "off");
  });
});

test("Git setup edit persists one reviewed branch and complete storage path", async () => {
  await withTempHome(async (agentDir) => {
    mkdirSync(agentDir, { recursive: true });
    const settings = v3S3Settings();
    (settings.storageConnections as Record<string, unknown>).git = {
      type: "git",
      remote: "git@github.com:user/pi-sync.git",
    };
    (settings.syncSetups as Record<string, unknown>).work = {
      storage: { connection: "git", branch: "pi-sync/work", path: "pi-sync/work" },
      sync: { include: ["settings.json"], automatic: false },
    };
    writeFileSync(localConfigPath(), JSON.stringify(settings), { mode: 0o600 });
    const inputs = ["pi-sync/archive", "archives/work"];
    const { ctx } = createMockContext({
      hasUI: true,
      mode: "tui",
      input: async () => inputs.shift(),
      select: async () => "Save sync setup",
    });
    await showEditGitTarget(ctx, await loadPartialConfig("work"));
    const config = await loadConfig("work");
    assert.equal(config.backend.type, "git");
    if (config.backend.type !== "git") return;
    assert.equal(config.backend.destination.branch, "pi-sync/archive");
    assert.equal(config.storagePath, "archives/work");
  });
});

test("Git setup edit requires a new branch when changing the storage path", async () => {
  await withTempHome(async (agentDir) => {
    mkdirSync(agentDir, { recursive: true });
    const settings = v3S3Settings();
    (settings.storageConnections as Record<string, unknown>).git = {
      type: "git",
      remote: "git@github.com:user/pi-sync.git",
    };
    (settings.syncSetups as Record<string, unknown>).work = {
      storage: { connection: "git", branch: "pi-sync/work", path: "pi-sync/work" },
      sync: { include: ["settings.json"], automatic: false },
    };
    writeFileSync(localConfigPath(), JSON.stringify(settings), { mode: 0o600 });
    const before = readFileSync(localConfigPath());
    const inputs = ["pi-sync/work", "archives/work"];
    const { ctx, notifications } = createMockContext({
      hasUI: true,
      mode: "tui",
      input: async () => inputs.shift(),
      select: async () => "Save sync setup",
    });
    assert.equal(await showEditGitTarget(ctx, await loadPartialConfig("work")), false);
    assert.match(notifications.at(-1)?.message ?? "", /storage path.*new Git branch/iu);
    assert.deepEqual(readFileSync(localConfigPath()), before);
  });
});

test("Git setup edit rejects coordinates changed while its review is open", async () => {
  await withTempHome(async (agentDir) => {
    mkdirSync(agentDir, { recursive: true });
    const settings = v3S3Settings();
    Object.assign(settings.storageConnections, {
      git: { type: "git", remote: "git@github.com:user/pi-sync.git" },
      archive: { type: "git", remote: "git@github.com:user/archive.git" },
    });
    (settings.syncSetups as Record<string, unknown>).work = {
      storage: { connection: "git", branch: "pi-sync/work", path: "pi-sync/work" },
      sync: { include: ["settings.json"], automatic: false },
    };
    writeFileSync(localConfigPath(), JSON.stringify(settings), { mode: 0o600 });
    const partial = await loadPartialConfig("work");
    const inputs = ["pi-sync/new", "archives/new"];
    const { ctx } = createMockContext({
      hasUI: true,
      mode: "tui",
      input: async () => inputs.shift(),
      select: async () => {
        await updateLocalConfig((current) => ({
          ...current,
          syncSetups: {
            ...current.syncSetups,
            work: {
              ...current.syncSetups.work,
              storage: {
                connection: "archive",
                branch: "pi-sync/rebound",
                path: "pi-sync/rebound",
              },
            },
          },
        }));
        return "Save sync setup";
      },
    });
    await assert.rejects(showEditGitTarget(ctx, partial), /changed while it was open/u);
    const config = await loadConfig("work");
    assert.equal(config.connectionName, "archive");
    assert.equal(config.storagePath, "pi-sync/rebound");
  });
});

test("Git setup preserves unknown empty-catalog settings and edit defaults retain the reviewed location", async () => {
  await withTempHome(async (agentDir) => {
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      localConfigPath(),
      JSON.stringify({
        version: 3,
        onSwitch: "ask-before-pull",
        storageConnections: {},
        syncSetups: {},
        future: { keep: true },
      }),
      { mode: 0o600 },
    );
    const inputs = ["git@github.com:user/pi-sync.git", "archives", "backups/home"];
    const choices = ["Recommended Pi settings", "Save setup"];
    let review = "";
    const { ctx } = createMockContext({
      hasUI: true,
      mode: "tui",
      input: async () => inputs.shift(),
      select: async (title: string) => {
        review = title;
        return choices.shift();
      },
    });
    assert.equal(await showGitSetup(ctx, "home"), true);
    assert.match(review, /settings version 10 for the entire file/u);
    assert.match(review, /Older Pi Sync clients and daemons cannot read any setup/u);
    assert.equal((await readLocalConfigObject())?.version, 10);
    assert.deepEqual((await readLocalConfigObject())?.future, { keep: true });
    const before = readFileSync(localConfigPath());
    const titles: string[] = [];
    const editCtx = createMockContext({
      hasUI: true,
      mode: "tui",
      input: async (title: string) => {
        titles.push(title);
        return "";
      },
      select: async () => "Save sync setup",
    });
    assert.equal(await showEditGitTarget(editCtx.ctx, await loadPartialConfig("home")), true);
    assert.match(titles[0], /Default: archives/u);
    assert.match(titles[1], /Default: backups\/home/u);
    assert.deepEqual(readFileSync(localConfigPath()), before);
  });
});

test("an initial setup cannot upgrade a catalog populated during review", async () => {
  await withTempHome(async (dir) => {
    mkdirSync(dir, { recursive: true });
    const inputs = ["git@github.com:user/pi-sync.git", "", ""];
    const before = JSON.stringify(v3S3Settings());
    const { ctx } = createMockContext({
      mode: "tui",
      input: async () => inputs.shift(),
      select: async (title: string) => {
        if (!title.includes("Review Git sync setup")) return "Minimal settings";
        writeFileSync(localConfigPath(), before);
        return "Save setup";
      },
    });
    await assert.rejects(showGitSetup(ctx, "work"), /Settings already exist/u);
    assert.equal(readFileSync(localConfigPath(), "utf8"), before);
  });
});

test("Git setup cancellation and secret-bearing remotes leave settings unchanged", async () => {
  await withTempHome(async (agentDir) => {
    mkdirSync(agentDir, { recursive: true });
    const before = Buffer.from(`${JSON.stringify(v3S3Settings())}\n`);
    writeFileSync(localConfigPath(), before, { mode: 0o600 });
    const inputs = ["bad", "https://user:secret@example.com/repo.git"];
    const { ctx, notifications } = createMockContext({
      hasUI: true,
      mode: "tui",
      input: async () => inputs.shift(),
    });
    assert.equal(await showAddGitStorageProfile(ctx), false);
    assert.deepEqual(readFileSync(localConfigPath()), before);
    assert.doesNotMatch(notifications.at(-1)?.message ?? "", /secret/u);
  });
});
