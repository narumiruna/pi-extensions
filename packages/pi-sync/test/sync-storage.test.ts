import assert from "node:assert/strict";
import fsSync, { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { S3Client } from "../src/engine/backends/s3/s3-client.js";
import { loadConfig, loadPartialConfig } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { configuredSessionDir } from "../src/engine/snapshot/session-paths.js";
import { isStaleLock, lockFileExists, readLock, unlock, withLock } from "../src/engine/state/lock.js";
import { LOCKFILE_FS_ADAPTER } from "../src/engine/state/lockfile-fs.js";
import { inspectOperationAvailability } from "../src/engine/state/operation-availability.js";
import { ensureStateDir, lockPath, readState, statePathForConfig } from "../src/engine/state/sync-state-store.js";
import { backupLocal, doctor, status } from "../src/engine/sync/sync-operations.js";
import {
  appliedFileHashMap,
  canPullRemoteSessionsOnFirstSync,
  canPullRemoteSettingsOnFirstSync,
  filterSnapshotForConfigPolicy,
  hasRemoteChanges,
  isCloudflareR2Endpoint,
  isEnabled,
  isExplicitlyEnabled,
  mergeRemotePreservedFiles,
  mergeRemoteSessionFiles,
  protectSnapshotApplyPlan,
  scanSnapshot,
  sessionTokenWarnings,
  settingsHashesMatchState,
  settingsHashMap,
  snapshotWithoutSessions,
} from "../src/sync.js";
import { requiredConfig, snapshot, v3S3Settings, withEnv, withTempHome } from "./helpers.js";
import { MemorySyncBackend } from "./memory-sync-backend.js";
import { mergeOptions } from "./merge-options.js";
import { writeOldLock } from "./old-lock-helper.js";

initTheme("dark", false);

test("unconfigured extra top-level files are filtered locally and preserved on upload", () => {
  const settings = { path: "settings.json", content: Buffer.from("settings") };
  const custom = { path: "LOCAL.md", content: Buffer.from("custom") };
  const configured = { path: "CONFIGURED.md", content: Buffer.from("configured") };
  const session = { path: "sessions/--project--/session.jsonl", content: Buffer.from("session") };
  const unsafeSession = { path: "sessions/../evil.jsonl", content: Buffer.from("evil") };
  const reservedExtra = { path: "skills", content: Buffer.from("reserved") };
  const builtInCaseExtra = { path: "Settings.json", content: Buffer.from("duplicate") };
  const remote = {
    ...snapshot([custom, configured, session, unsafeSession, reservedExtra, builtInCaseExtra, settings]),
    syncSessions: true,
  };
  const config = {
    ...requiredConfig(),
    region: "auto",
    profile: "default",
    prefix: "pi-sync",
    syncSessions: false,
    extraFiles: ["CONFIGURED.md"],
  };

  const filtered = filterSnapshotForConfigPolicy(remote, config);
  assert.deepEqual(filtered.files.map((file) => file.path).sort(), ["CONFIGURED.md", "settings.json"]);
  assert.deepEqual(
    filterSnapshotForConfigPolicy(
      snapshot([{ path: "append_system.md", content: Buffer.from("append") }]),
      config,
    ).files.map((file) => file.path),
    ["APPEND_SYSTEM.md"],
  );
  assert.notEqual(filterSnapshotForConfigPolicy(remote, config, { regenerateId: true }).id, remote.id);
  assert.deepEqual(
    filterSnapshotForConfigPolicy(remote, { ...config, syncSessions: true })
      .files.map((file) => file.path)
      .sort(),
    ["CONFIGURED.md", "sessions/--project--/session.jsonl", "settings.json"],
  );
  const lowerCaseRemoteExtra = filterSnapshotForConfigPolicy(
    snapshot([{ path: "local.md", content: Buffer.from("local") }]),
    {
      ...config,
      extraFiles: ["LOCAL.md"],
    },
  );
  assert.deepEqual(
    lowerCaseRemoteExtra.files.map((file) => file.path),
    ["LOCAL.md"],
  );
  assert.equal(
    hasRemoteChanges(
      lowerCaseRemoteExtra,
      {
        version: 1,
        profile: "default",
        lastAppliedSnapshot: lowerCaseRemoteExtra.id,
        lastFileHashes: Object.fromEntries(
          snapshot([{ path: "local.md", content: Buffer.from("local") }]).files.map((file) => [file.path, file.sha256]),
        ),
        extraFiles: ["LOCAL.md"],
      },
      { ...config, extraFiles: ["LOCAL.md"] },
    ),
    false,
  );
  assert.deepEqual(
    mergeRemotePreservedFiles(snapshot([settings]), remote, config).files.map((file) => file.path),
    ["LOCAL.md", "sessions/--project--/session.jsonl", "settings.json"],
  );
  assert.deepEqual(
    mergeRemotePreservedFiles(snapshot([settings]), remote, {
      ...config,
      extraFiles: ["CONFIGURED.md", "LOCAL.md"],
    }).files.map((file) => file.path),
    ["sessions/--project--/session.jsonl", "settings.json"],
  );
  assert.deepEqual(
    mergeRemotePreservedFiles(
      snapshot([settings, { path: "local.md", content: Buffer.from("local") }]),
      remote,
      config,
    ).files.map((file) => file.path),
    ["local.md", "sessions/--project--/session.jsonl", "settings.json"],
  );
  assert.equal(
    hasRemoteChanges(
      filtered,
      {
        version: 1,
        profile: "default",
        lastAppliedSnapshot: remote.id,
        lastFileHashes: Object.fromEntries(snapshot([settings]).files.map((file) => [file.path, file.sha256])),
        extraFiles: [],
      },
      config,
    ),
    true,
  );
});

test("settings-only uploads preserve remote session files", () => {
  const settings = { path: "settings.json", content: Buffer.from("local") };
  const remoteSession = {
    path: "sessions/--project--/session.jsonl",
    content: Buffer.from("remote"),
  };
  const invalidSession = {
    path: "sessions/--project--/notes.txt",
    content: Buffer.from("skip"),
  };
  const deniedSession = {
    path: "sessions/--project--/token.jsonl",
    content: Buffer.from("skip"),
  };
  const local = snapshot([settings]);

  const merged = mergeRemoteSessionFiles(local, snapshot([remoteSession, invalidSession, deniedSession]));

  assert.notEqual(merged.id, local.id);
  assert.deepEqual(
    merged.files.map((file) => file.path),
    ["sessions/--project--/session.jsonl", "settings.json"],
  );
  assert.equal(merged.syncSessions, true);

  const emptySessionSet = mergeRemoteSessionFiles(local, { ...snapshot([]), syncSessions: true });
  assert.notEqual(emptySessionSet.id, local.id);
  assert.deepEqual(
    emptySessionSet.files.map((file) => file.path),
    ["settings.json"],
  );
  assert.equal(emptySessionSet.syncSessions, true);
});

test("sync state tracks selection-policy changes without treating deselection as remote deletion", () => {
  const remote = snapshot([
    { path: "settings.json", content: Buffer.from("settings") },
    { path: "keybindings.json", content: Buffer.from("keys") },
  ]);
  const selectedSettings = {
    ...requiredConfig(),
    region: "auto",
    profile: "default",
    prefix: "pi-sync",
    syncFiles: ["settings.json"],
    syncSessions: false,
    extraFiles: [],
  };
  const legacyState = {
    version: 1,
    profile: "default",
    lastAppliedSnapshot: remote.id,
    lastFileHashes: Object.fromEntries(remote.files.map((file) => [file.path, file.sha256])),
  };
  assert.equal(hasRemoteChanges(remote, legacyState, selectedSettings), false);

  const previouslyEmptyState = {
    ...legacyState,
    lastFileHashes: {},
    syncFiles: [],
  };
  assert.equal(hasRemoteChanges(remote, previouslyEmptyState, selectedSettings), true);
});

test("settings hash maps ignore session differences for first sync checks", () => {
  const local = snapshot([
    { path: "settings.json", content: Buffer.from("settings") },
    { path: "sessions/--project--/local.jsonl", content: Buffer.from("local") },
  ]);
  const remote = snapshot([
    { path: "settings.json", content: Buffer.from("settings") },
    { path: "sessions/--project--/remote.jsonl", content: Buffer.from("remote") },
  ]);

  assert.deepEqual(settingsHashMap(local), settingsHashMap(remote));
  const state = {
    version: 1,
    profile: "default",
    lastAppliedSnapshot: "old",
    lastFileHashes: Object.fromEntries(local.files.map((file) => [file.path, file.sha256])),
  };
  const config = {
    ...requiredConfig(),
    region: "auto",
    profile: "default",
    prefix: "pi-sync",
    syncSessions: false,
  };

  assert.equal(settingsHashesMatchState(remote, state), true);
  assert.equal(hasRemoteChanges(remote, state, config), false);
  assert.equal(hasRemoteChanges(remote, state, { ...config, syncSessions: true }), true);
  assert.equal(
    hasRemoteChanges(snapshot([{ path: "settings.json", content: Buffer.from("changed") }]), state, config),
    true,
  );
});

test("first sync only auto-pulls remote files when local files are not at risk", () => {
  const settings = { path: "settings.json", content: Buffer.from("settings") };
  const appendSystem = { path: "APPEND_SYSTEM.md", content: Buffer.from("append") };
  const changedSettings = { path: "settings.json", content: Buffer.from("changed") };
  const remoteOnly = snapshot([{ path: "sessions/--project--/remote.jsonl", content: Buffer.from("r") }]);
  const shared = { path: "sessions/--project--/shared.jsonl", content: Buffer.from("same") };
  const changed = { path: "sessions/--project--/shared.jsonl", content: Buffer.from("changed") };

  assert.equal(canPullRemoteSettingsOnFirstSync(snapshot([settings]), snapshot([settings, appendSystem])), true);
  assert.equal(canPullRemoteSettingsOnFirstSync(snapshot([settings]), snapshot([changedSettings])), false);
  assert.equal(canPullRemoteSettingsOnFirstSync(snapshot([appendSystem]), snapshot([settings])), false);
  assert.equal(canPullRemoteSessionsOnFirstSync(snapshot([]), remoteOnly), true);
  assert.equal(canPullRemoteSessionsOnFirstSync(snapshot([shared]), snapshot([shared])), true);
  assert.equal(canPullRemoteSessionsOnFirstSync(snapshot([shared]), remoteOnly), false);
  assert.equal(canPullRemoteSessionsOnFirstSync(snapshot([changed]), snapshot([shared])), false);
});

test("snapshotWithoutSessions clears session opt-in even when no session files exist", () => {
  const source = {
    ...snapshot([{ path: "settings.json", content: Buffer.from("{}") }]),
    syncSessions: true,
    selection: { version: 1 as const, include: ["settings.json", "sessions"] },
  };
  const filtered = snapshotWithoutSessions(source);

  assert.equal(filtered.syncSessions, false);
  assert.deepEqual(filtered.selection, { version: 1, include: ["settings.json"] });
  assert.notEqual(filtered.id, source.id);
  assert.deepEqual(
    filtered.files.map((file) => file.path),
    ["settings.json"],
  );
});

test("protected session apply plans keep the live session file", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pi-sync-protect-"));
  const live = path.join(root, "sessions", "--project--", "live.jsonl");
  const old = path.join(root, "sessions", "--project--", "old.jsonl");
  const plan = protectSnapshotApplyPlan(
    root,
    {
      writes: [
        { target: live, content: Buffer.from("remote") },
        { target: path.join(root, "settings.json"), content: Buffer.from("{}") },
      ],
      deletes: [live, old],
    },
    new Set(["sessions/--project--/live.jsonl"]),
  );

  assert.deepEqual(
    plan.writes.map((item) => item.target),
    [path.join(root, "settings.json")],
  );
  assert.deepEqual(plan.deletes, [old]);

  const current = snapshot([
    { path: "sessions/--project--/live.jsonl", content: Buffer.from("local") },
    { path: "sessions/--project--/old.jsonl", content: Buffer.from("old") },
  ]);
  const remote = snapshot([
    { path: "settings.json", content: Buffer.from("{}") },
    { path: "sessions/--project--/live.jsonl", content: Buffer.from("remote") },
  ]);
  const hashes = appliedFileHashMap(remote, current, new Set(["sessions/--project--/live.jsonl"]));

  assert.equal(
    hashes["sessions/--project--/live.jsonl"],
    current.files.find((file) => file.path === "sessions/--project--/live.jsonl")?.sha256,
  );
  assert.equal(hashes["settings.json"], remote.files.find((file) => file.path === "settings.json")?.sha256);
  const config = {
    ...requiredConfig(),
    region: "auto",
    profile: "default",
    prefix: "pi-sync",
    syncSessions: true,
  };
  const protectedState = {
    version: 1,
    profile: "default",
    lastAppliedSnapshot: remote.id,
    lastFileHashes: hashes,
    syncSessions: true,
    extraFiles: [],
  };
  assert.equal(hasRemoteChanges(remote, protectedState, config), false);

  const advancedRemote = { ...remote, id: "advanced" };
  assert.equal(hasRemoteChanges(advancedRemote, protectedState, config), true);
  assert.equal(
    hasRemoteChanges(advancedRemote, protectedState, config, new Set(["sessions/--project--/live.jsonl"])),
    false,
  );
});

test("session backups include session jsonl files when enabled", async () => {
  await withTempHome(async (agentDir) => {
    mkdirSync(path.join(agentDir, "sessions", "--project--"), { recursive: true });
    writeFileSync(path.join(agentDir, "settings.json"), "{}\n");
    writeFileSync(path.join(agentDir, "sessions", "--project--", "session.jsonl"), "{}\n");

    const backupPath = await backupLocal("default", { syncSessions: true });
    const backup = JSON.parse(gunzipSync(readFileSync(backupPath)).toString("utf8"));

    assert.ok(backup.files.some((file: { path: string }) => file.path === "sessions/--project--/session.jsonl"));
  });
});

test("snapshot backups expand a tilde-configured agent directory", async () => {
  await withTempHome(async (defaultAgentDir) => {
    const home = path.resolve(defaultAgentDir, "../../");
    const tildeAgentDir = path.join(home, ".pi", "agent-tilde");
    mkdirSync(tildeAgentDir, { recursive: true });
    writeFileSync(path.join(tildeAgentDir, "settings.json"), '{"tilde":true}\n');

    await withEnv({ PI_CODING_AGENT_DIR: "~/.pi/agent-tilde" }, async () => {
      const backupPath = await backupLocal("tilde");
      const backup = JSON.parse(gunzipSync(readFileSync(backupPath)).toString("utf8"));
      assert.ok(backup.files.some((file: { path: string }) => file.path === "settings.json"));
      assert.equal(backupPath.startsWith(tildeAgentDir), true);
    });
  });
});

test("session backups honor the configured session directory fallback", async () => {
  await withTempHome(async (agentDir) => {
    const sessionDir = path.join(path.dirname(agentDir), "custom-sessions");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(path.join(sessionDir, "--project--"), { recursive: true });
    writeFileSync(path.join(agentDir, "settings.json"), `${JSON.stringify({ sessionDir })}\n`);
    writeFileSync(path.join(sessionDir, "--project--", "configured.jsonl"), "{}\n");

    const backupPath = await backupLocal("configured", { syncSessions: true });
    const backup = JSON.parse(gunzipSync(readFileSync(backupPath)).toString("utf8"));
    assert.ok(backup.files.some((file: { path: string }) => file.path === "sessions/--project--/configured.jsonl"));
  });
});

test("security and configuration helpers detect secrets and R2 session-token warnings", () => {
  const secret = Buffer.from("FIRECRAWL_API_KEY=sk-12345678901234567890");
  assert.deepEqual(scanSnapshot(snapshot([{ path: "settings.json", content: secret }])), ["settings.json"]);
  assert.equal(isCloudflareR2Endpoint("https://abc.r2.cloudflarestorage.com"), true);
  assert.equal(isCloudflareR2Endpoint("https://s3.amazonaws.com"), false);
  assert.equal(sessionTokenWarnings({ endpoint: "https://abc.r2.cloudflarestorage.com", sessionToken: "x" }).length, 1);
  assert.equal(isEnabled("off", true), false);
  assert.equal(isEnabled(undefined, true), true);
  assert.equal(isExplicitlyEnabled("true"), true);
  assert.equal(isExplicitlyEnabled("tru"), false);
  assert.equal(isExplicitlyEnabled(""), false);
});

function s3ClientConfig() {
  const flat = requiredConfig();
  return {
    type: "s3" as const,
    profile: {
      kind: "r2" as const,
      endpoint: flat.endpoint,
      region: "auto",
      accessKeyId: flat.accessKeyId,
      secretAccessKey: flat.secretAccessKey,
    },
    destination: { bucket: flat.bucket, prefix: "pi-sync", namespace: "default" },
  };
}

test("getJson retries on empty R2 response body and eventually succeeds", async () => {
  const originalFetch = globalThis.fetch;
  const responses = [
    new Response("", { status: 200, headers: { etag: "w/empty1" } }),
    new Response("", { status: 200, headers: { etag: "w/empty2" } }),
    new Response(JSON.stringify({ snapshot: "snap-1", sha256: "abc" }), {
      status: 200,
      headers: { etag: "w/ok" },
    }),
  ];
  let calls = 0;
  globalThis.fetch = (async () => {
    const response = responses[Math.min(calls, responses.length - 1)];
    calls += 1;
    return response;
  }) as typeof globalThis.fetch;
  try {
    const client = new S3Client(s3ClientConfig());
    const result = await client.getJson<{ snapshot: string; sha256: string }>("latest.json");
    assert.equal(result.missing, false);
    assert.equal(result.value?.snapshot, "snap-1");
    assert.equal(result.etag, "w/ok");
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getJson throws after retrying a persistently empty R2 response body", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response("", { status: 200, headers: { etag: "w/empty" } });
  }) as typeof globalThis.fetch;
  try {
    const client = new S3Client(s3ClientConfig());
    await assert.rejects(client.getJson("latest.json"), /empty body/);
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getJson does not retry a non-empty malformed response body", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response("{", { status: 200, headers: { etag: "w/malformed" } });
  }) as typeof globalThis.fetch;
  try {
    const client = new S3Client(s3ClientConfig());
    await assert.rejects(client.getJson("latest.json"), SyntaxError);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getBuffer retries on empty R2 response body and eventually succeeds", async () => {
  const originalFetch = globalThis.fetch;
  const payload = Buffer.from("snapshot-payload");
  const responses = [
    new Response("", { status: 200, headers: { etag: "w/empty1" } }),
    new Response("", { status: 200, headers: { etag: "w/empty2" } }),
    new Response(new Uint8Array(payload), { status: 200, headers: { etag: "w/ok" } }),
  ];
  let calls = 0;
  globalThis.fetch = (async () => {
    const response = responses[Math.min(calls, responses.length - 1)];
    calls += 1;
    return response;
  }) as typeof globalThis.fetch;
  try {
    const client = new S3Client(s3ClientConfig());
    const result = await client.getBuffer("snapshots/snap-1.json.gz");
    assert.equal(result.missing, false);
    assert.deepEqual(result.value, payload);
    assert.equal(result.etag, "w/ok");
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getBuffer throws after retrying a persistently empty R2 response body", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response("", { status: 200, headers: { etag: "w/empty" } });
  }) as typeof globalThis.fetch;
  try {
    const client = new S3Client(s3ClientConfig());
    await assert.rejects(client.getBuffer("snapshots/snap-1.json.gz"), /empty body/);
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("old unreadable locks require explicit stale unlock before recovery", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    const { ctx } = createMockContext({ hasUI: true });

    for (const contents of ["", "{not valid json"]) {
      writeOldLock(contents);
      let ran = false;
      await assert.rejects(
        withLock("test", async () => {
          ran = true;
        }),
        /unreadable/,
      );
      assert.equal(ran, false);
      assert.equal(await lockFileExists(), true);

      await unlock(ctx, { ...mergeOptions, stale: true });
      assert.equal(await lockFileExists(), false);
      assert.equal(await withLock("test", async () => "ok"), "ok");
    }
  });
});

test("withLock never reclaims an aged lock that a legacy writer still owns", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    const legacyHandle = await fs.open(lockPath(), "wx");
    const old = new Date(Date.now() - 60_000);
    await fs.utimes(lockPath(), old, old);
    let ran = false;
    try {
      await assert.rejects(
        withLock("test", async () => {
          ran = true;
        }),
        /unreadable/,
      );
      assert.equal(ran, false);

      await legacyHandle.writeFile(
        JSON.stringify({
          id: "legacy",
          pid: process.pid,
          command: "sync",
          startedAt: new Date().toISOString(),
        }),
      );
      await assert.rejects(
        withLock("test", async () => undefined),
        /already running/,
      );
    } finally {
      await legacyHandle.close();
      await fs.rm(lockPath(), { force: true });
    }
  });
});

test("withLock does not reclaim a lock file that may still be initializing", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    writeFileSync(lockPath(), "");
    let ran = false;
    await assert.rejects(
      withLock("test", async () => {
        ran = true;
      }),
      /unreadable/,
    );
    assert.equal(ran, false);
  });
});

test("unlock keeps a fresh unreadable lock unless stale removal is explicit", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    writeFileSync(lockPath(), "");
    const { ctx, notifications } = createMockContext({ hasUI: true });

    await unlock(ctx, { ...mergeOptions, stale: false });
    assert.equal(await lockFileExists(), true);
    assert.match(notifications.at(-1)?.message ?? "", /unreadable/);

    await unlock(ctx, { ...mergeOptions, stale: true });
    assert.equal(await lockFileExists(), false);
    assert.match(notifications.at(-1)?.message ?? "", /Removed unreadable/);
  });
});

test("stale unlock rechecks unreadable metadata before removing it", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    writeFileSync(lockPath(), "");
    const originalReadFile = fs.readFile;
    let lockReads = 0;
    fs.readFile = (async (...args: Parameters<typeof fs.readFile>) => {
      const result = await originalReadFile(...args);
      if (args[0] === lockPath() && lockReads++ === 0) {
        await fs.writeFile(
          lockPath(),
          JSON.stringify({
            id: "legacy",
            pid: process.pid,
            command: "sync",
            startedAt: new Date().toISOString(),
          }),
        );
      }
      return result;
    }) as typeof fs.readFile;

    try {
      const { ctx, notifications } = createMockContext({ hasUI: true });
      await unlock(ctx, { ...mergeOptions, stale: true });

      assert.equal(await lockFileExists(), true);
      assert.match(notifications.at(-1)?.message ?? "", /not stale|still live/);
    } finally {
      fs.readFile = originalReadFile;
      await fs.rm(lockPath(), { force: true });
    }
  });
});

test("unlock cannot remove the lock for an active guarded sync", async () => {
  await withTempHome(async () => {
    let releaseRun: (() => void) | undefined;
    const keepRunning = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const running = withLock("test", async () => {
      markStarted?.();
      await keepRunning;
    });
    await started;

    const { ctx, notifications } = createMockContext({ hasUI: true });
    try {
      await unlock(ctx, { ...mergeOptions, stale: true });
      assert.equal(await lockFileExists(), true);
      assert.match(notifications.at(-1)?.message ?? "", /currently running/);
    } finally {
      releaseRun?.();
      await running;
    }
    assert.equal(await lockFileExists(), false);
  });
});

test("unlock reports when a dead owner's guard is still expiring", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    writeFileSync(
      lockPath(),
      JSON.stringify({
        id: "dead-owner",
        pid: 2_147_483_647,
        command: "sync",
        startedAt: new Date().toISOString(),
      }),
    );
    mkdirSync(`${lockPath()}.guard`);
    const { ctx, notifications } = createMockContext({ hasUI: true });

    await unlock(ctx, { ...mergeOptions, stale: true });
    assert.equal(await lockFileExists(), true);
    assert.match(notifications.at(-1)?.message ?? "", /owner exited.*guard expires/);
  });
});

function abandonedLock() {
  return {
    id: "abandoned",
    version: 2 as const,
    pid: 2_147_483_647,
    command: "push",
    startedAt: new Date().toISOString(),
  };
}

test.each(["push", "pull", "sync", "rollback", "sync-check", "recovery"])(
  "%s takes over an abandoned compatible lock only after its guard expires",
  async (command) => {
    await withTempHome(async () => {
      await ensureStateDir();
      const lock = abandonedLock();
      writeFileSync(lockPath(), JSON.stringify(lock));
      const guard = `${lockPath()}.guard`;
      mkdirSync(guard);
      await assert.rejects(
        withLock(command, async () => assert.fail("guard held")),
        { code: "ELOCKED" },
      );
      assert.deepEqual(await readLock(), lock);
      const expired = new Date(Date.now() - 60_000);
      await fs.utimes(guard, expired, expired);
      assert.deepEqual(await inspectOperationAvailability(), { kind: "free", abandoned: lock });
      assert.deepEqual(await readLock(), lock);
      await withLock(command, async () => {
        const owner = await readLock();
        assert.equal(owner?.pid, process.pid);
        assert.equal(owner?.command, command);
        assert.equal(owner?.version, 2);
        assert.notEqual(owner?.id, lock.id);
      });
      assert.equal(await lockFileExists(), false);
    });
  },
);

for (const replaced of [false, true]) {
  const assertGuardCleanup = async (guard: string) => {
    assert.equal(await readLock(), undefined);
    if (replaced) {
      assert.ok((await fs.lstat(guard)).isDirectory());
      await assert.rejects(
        withLock("sync", async () => assert.fail()),
        { code: "ELOCKED" },
      );
    } else {
      await assert.rejects(fs.lstat(guard), { code: "ENOENT" });
      await withLock("sync", async () => assert.equal((await readLock())?.command, "sync"));
    }
  };

  test(`failed macOS guard pin cleans up only its own directory (replaced=${replaced})`, () =>
    withTempHome(async () => {
      await ensureStateDir();
      const guard = `${lockPath()}.guard`;
      const platform = Object.getOwnPropertyDescriptor(process, "platform");
      assert.ok(platform);
      const open = fsSync.openSync;
      const pin = vi.spyOn(fsSync, "openSync").mockImplementation((file, flags, mode) => {
        if (file !== guard) return open(file, flags, mode);
        if (replaced) {
          renameSync(guard, `${guard}.old`);
          mkdirSync(guard);
        }
        throw Object.assign(new Error("Too many open files"), { code: "EMFILE" });
      });
      try {
        Object.defineProperty(process, "platform", { value: "darwin" });
        syncBuiltinESMExports();
        await assert.rejects(
          withLock("push", async () => assert.fail()),
          { code: "EMFILE" },
        );
      } finally {
        Object.defineProperty(process, "platform", platform);
        pin.mockRestore();
        syncBuiltinESMExports();
      }
      await assertGuardCleanup(guard);
    }));

  test(`failed guard probe cleans up only its own directory (replaced=${replaced})`, () =>
    withTempHome(async () => {
      await ensureStateDir();
      const guard = `${lockPath()}.guard`;
      const probe = vi.spyOn(LOCKFILE_FS_ADAPTER, "utimes").mockImplementationOnce((_file, _atime, _mtime, done) => {
        if (replaced) {
          renameSync(guard, `${guard}.old`);
          mkdirSync(guard);
        }
        done(new Error("guard probe failed"));
      });
      try {
        await assert.rejects(
          withLock("push", async () => assert.fail()),
          /guard probe failed/,
        );
      } finally {
        probe.mockRestore();
      }
      await assertGuardCleanup(guard);
    }));
}

test("a clock jump cannot cost a live owner its guard", async () => {
  await withTempHome(async () => {
    await withLock("sync", async () => {
      const guard = `${lockPath()}.guard`;
      const expired = new Date(Date.now() - 60_000);
      await fs.utimes(guard, expired, expired);
      const initial = await fs.lstat(guard);
      await assert.rejects(
        withLock("pull", async () => assert.fail("live owner")),
        { code: "ELOCKED" },
      );
      assert.equal((await fs.lstat(guard)).ino, initial.ino);
      assert.equal((await readLock())?.pid, process.pid);
    });
    assert.equal(await lockFileExists(), false);
    await assert.rejects(fs.lstat(`${lockPath()}.guard`), { code: "ENOENT" });
  });
});

test("an old lock is not death evidence for a live, reused or unverifiable PID", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    const lock = { ...abandonedLock(), pid: process.pid, startedAt: new Date(0).toISOString() };
    writeOldLock(JSON.stringify(lock));
    assert.equal(isStaleLock(lock), false);
    await assert.rejects(
      withLock("sync", async () => assert.fail()),
      /already running/,
    );
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("denied"), { code: "EPERM" });
    });
    try {
      assert.equal(isStaleLock(lock), false);
      assert.equal((await inspectOperationAvailability()).kind, "unverified");
      await assert.rejects(
        withLock("sync", async () => assert.fail()),
        /cannot verify/,
      );
      const { ctx } = createMockContext({ hasUI: true });
      await unlock(ctx, { ...mergeOptions, stale: true });
      assert.deepEqual(await readLock(), lock);
    } finally {
      kill.mockRestore();
    }
  });
});

test("transaction recovery cannot bypass the legacy publisher check", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    for (const command of ["sync", "push", "rollback", "history repair", "unknown"]) {
      const bytes = JSON.stringify({ ...abandonedLock(), command, version: undefined });
      writeOldLock(bytes);
      await assert.rejects(
        withLock("recovery", async () => assert.fail(), { reclaimStale: true }),
        /remote write is pending/,
      );
      assert.equal(readFileSync(lockPath(), "utf8"), bytes);
    }
    for (const command of ["pull", "sync-check", "recovery"]) {
      writeOldLock(JSON.stringify({ ...abandonedLock(), command, version: undefined }));
      await withLock("sync", async () => assert.equal((await readLock())?.pid, process.pid));
    }
  });
});

test("reclaim checks death again after the second lock read", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    const lock = abandonedLock();
    writeFileSync(lockPath(), JSON.stringify(lock));
    const kill = vi
      .spyOn(process, "kill")
      .mockReturnValue(true)
      .mockImplementationOnce(() => {
        throw Object.assign(new Error("exited"), { code: "ESRCH" });
      });
    try {
      await assert.rejects(
        withLock("push", async () => assert.fail()),
        /lock changed/,
      );
      assert.equal(kill.mock.calls.length, 2);
      assert.deepEqual(await readLock(), lock);
    } finally {
      kill.mockRestore();
    }
  });
});

test("replacement during inspection and release preserves the successor lock", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    const lock = abandonedLock();
    const replacement = { ...lock, command: "sync" };
    writeFileSync(lockPath(), JSON.stringify(lock));
    const originalReadFile = fs.readFile;
    let swapped = false;
    fs.readFile = (async (...args: Parameters<typeof fs.readFile>) => {
      const result = await originalReadFile(...args);
      if (args[0] === lockPath() && !swapped) {
        swapped = true;
        await fs.rename(lockPath(), `${lockPath()}.old`);
        writeFileSync(lockPath(), JSON.stringify(replacement));
      }
      return result;
    }) as typeof fs.readFile;
    try {
      await assert.rejects(
        withLock("push", async () => assert.fail()),
        /lock changed/,
      );
      assert.deepEqual(await readLock(), replacement);
    } finally {
      fs.readFile = originalReadFile;
    }
    const successor = { ...lock, id: "successor", pid: process.pid };
    await withLock("pull", async () => {
      writeFileSync(lockPath(), JSON.stringify(successor));
    });
    assert.deepEqual(await readLock(), successor);
  });
});

test("losing the guard during a transfer never removes a replacement guard or lock", async () => {
  await withTempHome(async () => {
    const guard = `${lockPath()}.guard`;
    const successor = { ...abandonedLock(), id: "successor", pid: process.pid };
    await assert.rejects(
      withLock("sync", async () => {
        await fs.rename(guard, `${guard}.old`);
        await fs.mkdir(guard);
        writeFileSync(lockPath(), JSON.stringify(successor));
      }),
      (error) => {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.errors.length, 2);
        for (const cause of error.errors) assert.match(cause.message, /operation guard changed/);
        return true;
      },
    );
    assert.ok((await fs.lstat(guard)).isDirectory());
    assert.deepEqual(await readLock(), successor);
  });
});

test("only one contender can take over an abandoned lock", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    writeFileSync(lockPath(), JSON.stringify(abandonedLock()));
    let entered = 0;
    const release = Promise.withResolvers<void>();
    const compete = () =>
      withLock("sync", async () => {
        entered++;
        await release.promise;
      });
    const contenders = [compete(), compete()];
    try {
      await assert.rejects(Promise.race(contenders), { code: "ELOCKED" });
    } finally {
      release.resolve();
    }
    const outcomes = await Promise.allSettled(contenders);
    assert.equal(entered, 1);
    assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(await lockFileExists(), false);
  });
});

test("withLock rejects a competing call while the first holds the lock", async (context) => {
  await withTempHome(async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const releaseHolder = () => release.resolve();
    context.signal.addEventListener("abort", releaseHolder, { once: true });
    const holder = withLock("holder", async () => {
      entered.resolve();
      await release.promise;
    });

    try {
      await Promise.race([entered.promise, holder.then(() => assert.fail("The holder did not acquire the lock."))]);
      await assert.rejects(
        withLock("contender", async () => assert.fail("The contender entered the critical section.")),
        { code: "ELOCKED" },
      );
    } finally {
      releaseHolder();
      context.signal.removeEventListener("abort", releaseHolder);
      await holder;
    }
  });
});

test("withLock rejects when a valid foreign lock is held", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    writeFileSync(
      lockPath(),
      JSON.stringify({
        id: "other",
        pid: process.pid,
        command: "push",
        startedAt: new Date().toISOString(),
      }),
    );
    await assert.rejects(
      withLock("test", async () => "ok"),
      /already running/,
    );
  });
});

test("readLock treats empty, whitespace, and corrupt lock files as absent", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    for (const contents of [
      "",
      "  \n  ",
      "{broken",
      "{}",
      "[]",
      "null",
      "1",
      JSON.stringify({
        id: "invalid-pid",
        pid: 2_147_483_648,
        command: "sync",
        startedAt: new Date().toISOString(),
      }),
    ]) {
      writeFileSync(lockPath(), contents);
      assert.equal(await readLock(), undefined, `expected undefined for ${JSON.stringify(contents)}`);
    }
  });
});

test.each([
  ["unreadable", /Operation lock: unreadable/u, "warning"],
  ["guard", /Operation lock: guard active.*metadata/u, "warning"],
  ["stale", /Operation lock: stale.*\/sync unlock --stale/u, "warning"],
  ["live", /Operation lock: held by PID/u, "info"],
  ["free", /Operation lock: free/u, "info"],
] as const)("compatibility doctor reports %s lock state", (kind, expected, level) =>
  withTempHome(async () => {
    await ensureStateDir();
    writeFileSync(localConfigPath(), JSON.stringify(v3S3Settings()), { mode: 0o600 });
    if (kind === "unreadable") writeFileSync(lockPath(), "{broken");
    else if (kind === "guard") mkdirSync(`${lockPath()}.guard`);
    else if (kind === "stale" || kind === "live") {
      writeFileSync(
        lockPath(),
        JSON.stringify({
          id: `${kind}-owner`,
          pid: kind === "live" ? process.pid : 2_147_483_647,
          command: "sync",
          startedAt: new Date().toISOString(),
        }),
      );
    }
    const { ctx, notifications } = createMockContext({ hasUI: true });
    await doctor(ctx, mergeOptions, () => new MemorySyncBackend());
    assert.match(notifications.at(-1)?.message ?? "", expected);
    assert.equal(notifications.at(-1)?.level, level);
  }),
);

test("diagnostics and status distinguish local takeover from publication recovery without modifying evidence", async () => {
  await withTempHome(async () => {
    await ensureStateDir();
    writeFileSync(localConfigPath(), JSON.stringify(v3S3Settings()), { mode: 0o600 });
    const evidence = `${statePathForConfig(await loadConfig())}.publication.json`;
    mkdirSync(path.dirname(evidence), { recursive: true });
    writeFileSync(evidence, "private evidence");
    const lock = abandonedLock();
    writeFileSync(lockPath(), JSON.stringify(lock));
    for (const inspect of [doctor, status]) {
      const { ctx, notifications } = createMockContext({ hasUI: true });
      await inspect(ctx, mergeOptions, () => new MemorySyncBackend());
      const report = notifications.at(-1);
      assert.equal(report?.level, "warning");
      assert.match(report?.message ?? "", /owner exited.*push.*Lock age:.*rechecks the lock/iu);
      assert.match(report?.message ?? "", /publication not verified.*\/sync sync/iu);
      assert.doesNotMatch(report?.message ?? "", /private evidence|unlock --stale/iu);
      assert.equal(readFileSync(evidence, "utf8"), "private evidence");
      assert.deepEqual(await readLock(), lock);
    }
  });
});

test("malformed non-lock JSON remains an explicit error", async () => {
  await withTempHome(async (agentDir) => {
    await ensureStateDir();

    writeFileSync(localConfigPath(), "{broken");
    await assert.rejects(loadPartialConfig(), SyntaxError);

    writeFileSync(path.join(agentDir, "pi-sync", "default.state.json"), "{broken");
    await assert.rejects(readState("default"), SyntaxError);

    writeFileSync(path.join(agentDir, "settings.json"), "{broken");
    await assert.rejects(configuredSessionDir(), SyntaxError);
  });
});
