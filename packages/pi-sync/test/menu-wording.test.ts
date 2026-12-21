import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { loadConfig } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { readStateForConfig, writeStateForConfig } from "../src/engine/state/sync-state-store.js";
import { showSyncManager } from "../src/ui/manager-ui.js";
import { withTempHome } from "./helpers.js";

function settings() {
  return {
    version: 3,
    activeSyncSetup: "home",
    onSwitch: "ask-before-pull",
    storageConnections: {
      r2: {
        type: "s3",
        endpoint: "https://example.r2.cloudflarestorage.com",
        region: "auto",
        credentials: { accessKeyId: "access", secretAccessKey: "secret" },
      },
      git: { type: "git", remote: "git@github.com:user/pi-sync.git" },
    },
    syncSetups: {
      home: {
        storage: { connection: "r2", bucket: "home-bucket", path: "pi-sync/home" },
        sync: { include: ["settings.json", "AGENTS.md"], automatic: true },
      },
      work: {
        storage: { connection: "git", branch: "snapshots", path: "pi-sync/work" },
        sync: { include: ["settings.json"], automatic: false },
      },
    },
  };
}

async function withSettings(run: () => Promise<void>, value: ReturnType<typeof settings> = settings()) {
  await withTempHome(async (agentDir) => {
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(localConfigPath(), JSON.stringify(value), { mode: 0o600 });
    await run();
  });
}

test("main menu uses only storage connection and sync setup resource wording", async () => {
  await withSettings(async () => {
    const titles: string[] = [];
    const { ctx } = createMockContext({
      hasUI: true,
      mode: "tui",
      select: async (title: string) => {
        titles.push(title);
        return undefined;
      },
    });
    await showSyncManager(ctx, async () => undefined);
    const rendered = titles.join("\n");
    assert.match(rendered, /^Manage sync · home$/mu);
    assert.match(rendered, /Storage: Cloudflare R2 · r2 · home-bucket · pi-sync\/home/u);
    assert.doesNotMatch(rendered, /Current sync setup:|\baccess\b|\bsecret\b/u);
    assert.match(rendered, /Remote status: Not checked/u);
    assert.doesNotMatch(rendered, /CURRENT STATE|Scheduler|Accounting/u);
    assert.doesNotMatch(rendered, /storage profile|sync target|saved connection|remote destination/iu);
  });
});

for (const [setup, path, storage] of [
  ["home", "./", "Cloudflare R2 · r2 · home-bucket · ./"],
  ["work", "pi-sync/work", "Git · git · snapshots · pi-sync/work"],
  ["work", "./", "Git · git · snapshots · ./"],
] as const) {
  test(`RPC main menu shows the ${setup} setup and its storage location at ${path}`, async () => {
    const value = settings();
    value.activeSyncSetup = setup;
    value.syncSetups[setup].storage.path = path;
    await withSettings(async () => {
      let frame = "";
      const { ctx } = createMockContext({
        mode: "rpc",
        select: async (title: string) => {
          frame = title;
          return undefined;
        },
      });
      await showSyncManager(ctx, async () => undefined);
      assert.ok(frame.startsWith(`Manage sync\nCurrent sync setup: ${setup}\nStorage: ${storage}\n`), frame);
      assert.doesNotMatch(frame, /git@github|\baccess\b|\bsecret\b/u);
    }, value);
  });
}

const generatedSnapshotId = "2026-11-28T04-22-55-475Z-1234abcd";
for (const mode of ["tui", "rpc"] as const) {
  test.each([
    ["no prior sync", undefined, "Never synced"],
    ["generated snapshot ID", generatedSnapshotId, generatedSnapshotId],
    ["oversized opaque ID", `old-${"界".repeat(30)}`, `old-${"界".repeat(17)}…`],
    ["ID containing terminal escapes", "opaque-\u001b[31mref\u001b[0m", "opaque-ref"],
  ])(`${mode} shows %s as plain text in the manager`, async (_case, snapshotId, expected) => {
    await withSettings(async () => {
      const config = await loadConfig();
      if (snapshotId) {
        await writeStateForConfig(config, { ...(await readStateForConfig(config)), lastAppliedSnapshot: snapshotId });
      }
      let frame = "";
      const { ctx } = createMockContext({
        mode,
        select: async (title: string) => {
          frame = title;
          return undefined;
        },
      });
      await showSyncManager(ctx, async () => undefined);
      assert.ok(frame.split("\n").includes(`Last applied snapshot: ${expected}`), frame);
      assert.doesNotMatch(frame, /\[0m|\[31m/u);
      assert.equal((await readStateForConfig(config)).lastAppliedSnapshot, snapshotId);
    });
  });
}

test("Sync setups list and detail expose current marker, Make current, edit, remove, and Back", async () => {
  await withSettings(async () => {
    const titles: string[] = [];
    const optionsSeen: string[][] = [];
    const choices = ["Settings", "Manage sync setups", "work", "Back", undefined, undefined, undefined];
    const { ctx } = createMockContext({
      hasUI: true,
      mode: "tui",
      select: async (title: string, options: string[]) => {
        titles.push(title);
        optionsSeen.push(options);
        return choices.shift();
      },
    });
    await showSyncManager(ctx, async () => undefined);
    const list = optionsSeen.find((items) => items.includes("home (current)"));
    assert.ok(list?.includes("Add sync setup"));
    const detail = optionsSeen.find((items) => items.includes("Make current…"));
    assert.deepEqual(detail, ["Make current…", "Edit storage location…", "Remove sync setup…", "Back"]);
    assert.match(titles.join("\n"), /Storage connection: git/u);
    assert.match(titles.join("\n"), /What to sync, where to store it/u);
    assert.match(titles.join("\n"), /make this setup current/u);
  });
});

test("Storage connections list and detail are symmetric and redact credentials", async () => {
  await withSettings(async () => {
    const titles: string[] = [];
    const optionsSeen: string[][] = [];
    const choices = ["Settings", "Manage storage connections", "r2", "Back", undefined, undefined, undefined];
    const { ctx } = createMockContext({
      hasUI: true,
      mode: "tui",
      select: async (title: string, options: string[]) => {
        titles.push(title);
        optionsSeen.push(options);
        return choices.shift();
      },
    });
    await showSyncManager(ctx, async () => undefined);
    const list = optionsSeen.find((items) => items.includes("Add storage connection"));
    assert.ok(list?.includes("r2"));
    const detail = titles.find((title) => title.includes("Storage connection “r2”")) ?? "";
    assert.match(detail, /Credentials: Settings file/u);
    assert.match(detail, /Used by: home/u);
    assert.match(titles.join("\n"), /Server addresses and sign-in details/u);
    assert.match(detail, /remove the listed sync setups first/u);
    assert.doesNotMatch(detail, /edit or remove/u);
    assert.doesNotMatch(detail, /access|secret/u);
  });
});

test("the sole current sync setup offers removal to return to an empty catalog", async () => {
  const value = settings();
  delete (value.syncSetups as Record<string, unknown>).work;
  delete (value.storageConnections as Record<string, unknown>).git;
  await withSettings(async () => {
    const titles: string[] = [];
    const optionsSeen: string[][] = [];
    const choices = ["Settings", "Manage sync setups", "home (current)", "Back", undefined, undefined, undefined];
    const { ctx } = createMockContext({
      hasUI: true,
      mode: "tui",
      select: async (title: string, options: string[]) => {
        titles.push(title);
        optionsSeen.push(options);
        return choices.shift();
      },
    });
    await showSyncManager(ctx, async () => undefined);
    const detail = optionsSeen.find((items) => items.includes("Edit storage location…"));
    assert.deepEqual(detail, ["Edit storage location…", "Remove sync setup…", "Back"]);
    assert.doesNotMatch(titles.join("\n"), /Remove unavailable/u);
  }, value);
});

test("S3-compatible lookalike hosts are not labeled as Cloudflare R2", async () => {
  const value = settings();
  value.storageConnections.r2.endpoint = "https://example.r2.cloudflarestorage.com.attacker.example";
  await withSettings(async () => {
    const titles: string[] = [];
    const choices = ["Settings", "Manage storage connections", "r2", "Back", undefined, undefined, undefined];
    const { ctx } = createMockContext({
      hasUI: true,
      mode: "tui",
      select: async (title: string) => {
        titles.push(title);
        return choices.shift();
      },
    });
    await showSyncManager(ctx, async () => undefined);
    const detail = titles.find((title) => title.includes("Storage connection “r2”")) ?? "";
    assert.match(detail, /Type: S3-compatible/u);
    assert.doesNotMatch(detail, /Type: Cloudflare R2/u);
  }, value);
});

test("RPC invalid settings offer only Done without mutating bytes", async () => {
  await withTempHome(async (agentDir) => {
    mkdirSync(agentDir, { recursive: true });
    const bytes = Buffer.from('{"version":2,"password":"hidden"}\n');
    writeFileSync(localConfigPath(), bytes, { mode: 0o600 });
    const choices: string[][] = [];
    const { ctx } = createMockContext({
      mode: "rpc",
      select: async (title: string, options: string[]) => {
        assert.match(title, /Settings file needs repair/u);
        assert.doesNotMatch(title, /hidden/u);
        choices.push(options);
        return options.includes("Done") ? "Done" : undefined;
      },
    });
    await showSyncManager(ctx, async () => assert.fail("Repair must not dispatch a command"));
    assert.deepEqual(choices, [["Done"]]);
    assert.deepEqual(readFileSync(localConfigPath()), bytes);
  });
});
