import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { executeCommand } from "../src/commands/command-execution.js";
import { configureEngineHost, engineHost } from "../src/engine/host.js";
import { loadConfig, syncCheckConfigFingerprint } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { updateLocalConfig } from "../src/engine/settings/settings-store.js";
import type { PiSyncSettingsV3 } from "../src/engine/settings/settings-types.js";
import { writeStateForConfig } from "../src/engine/state/sync-state-store.js";
import { pull } from "../src/engine/sync/sync-mutations.js";
import { syncBoth } from "../src/engine/sync/sync-operations.js";
import { createSyncLoaders } from "../src/sync/sync-loaders.js";
import type { RunRouteIntent } from "../src/ui/cancellable-operation.js";
import { showSyncManager } from "../src/ui/manager-ui.js";
import { snapshot, v3S3Settings, withTempHome } from "./helpers.js";
import { MemorySyncBackend } from "./memory-sync-backend.js";

initTheme("dark", false);

const setupActions = [
  ["Sync now", "sync"],
  ["Pull from remote", "pull"],
  ["Push to remote", "push"],
  ["View differences", "diff"],
  ["History", "history"],
  ["Review unresolved conflicts", "conflicts"],
  ["Settings", undefined],
] as const;

async function configured(run: (agentDir: string) => Promise<void>) {
  await withTempHome(async (agentDir) => {
    mkdirSync(agentDir, { recursive: true });
    const settings = v3S3Settings() as PiSyncSettingsV3;
    settings.syncSetups.work = {
      storage: { connection: "r2", bucket: "pi-sync-test", path: "pi-sync/work" },
      sync: { include: ["settings.json"], automatic: false, agentMode: true },
    };
    writeFileSync(localConfigPath(), JSON.stringify(settings), { mode: 0o600 });
    await run(agentDir);
  });
}

async function exposeAction(label: string) {
  if (label === "Review unresolved conflicts")
    await writeStateForConfig(await loadConfig("home"), {
      version: 2,
      profile: "home",
      lastFileHashes: {},
      unresolved: [{ paths: ["settings.json"], artifact: "fixture" }],
    });
}

for (const mode of ["tui", "rpc"] as const) {
  test(`${mode} manager keeps Pull from remote available with another Pi open`, () =>
    configured(async () => {
      configureEngineHost({ ...engineHost(), hasOtherProcess: async () => true });
      const screens: string[][] = [];
      const context = createMockContext({
        mode,
        select: async (_title: string, choices: string[]) => {
          screens.push(choices);
          return undefined;
        },
      });
      await showSyncManager(context.ctx, async () => assert.fail("No transfer was requested."));
      assert.deepEqual(screens[0]?.slice(0, 4), [
        mode === "tui" ? "Sync…" : "Sync now",
        "Pull from remote",
        "Push to remote",
        "View differences",
      ]);
      assert.deepEqual(context.notifications, []);
    }));

  for (const [label] of setupActions) {
    test(`${mode} manager refuses stale ${label} after active setup A becomes B`, async () => {
      await configured(async () => {
        await exposeAction(label);
        const owner = new AbortController();
        const frames: string[] = [];
        let confirmations = 0;
        const context = createMockContext({
          mode,
          select: async (title: string) => {
            frames.push(title);
            if (frames.length > 1) return undefined;
            await updateLocalConfig((settings) => ({ ...settings, activeSyncSetup: "work" }));
            return label;
          },
          confirm: async () => {
            confirmations += 1;
            return true;
          },
        });
        const routes: string[] = [];
        await showSyncManager(
          context.ctx,
          async (route) => {
            routes.push(route);
            return { kind: "completed" };
          },
          owner.signal,
        );
        assert.deepEqual(routes, []);
        assert.equal(confirmations, 0);
        assert.equal(frames.length, 2);
        const setupLine = mode === "tui" ? "Manage sync · " : "Current sync setup: ";
        assert.ok(frames[0]?.includes(`${setupLine}home\n`));
        assert.ok(frames[1]?.includes(`${setupLine}work\n`));
        assert.match(context.notifications.at(-1)?.message ?? "", /Sync setup changed while the manager was open/u);
        assert.equal((await loadConfig()).setupName, "work");
      });
    });
  }
}

for (const mode of ["tui", "rpc"] as const) {
  for (const route of ["direct", "review-force"] as const) {
    test(`${mode} ${route} Pull reports unverifiable access once before reading storage`, () =>
      configured(async () => {
        const failedProbe = async () => {
          throw new Error("private probe failure");
        };
        configureEngineHost({ ...engineHost(), hasOtherProcess: route === "direct" ? failedProbe : undefined });
        const { ctx, notifications } = createMockContext({ mode });
        const loaders = createSyncLoaders({
          loadSyncOperations: async () => ({
            ...(await import("../src/sync/sync-operations.js")),
            pull: (owned, options) => pull(owned, options, () => assert.fail("Unexpected storage access.")),
          }),
        });
        const fingerprint = syncCheckConfigFingerprint(await loadConfig("home"));
        const result =
          route === "direct"
            ? await executeCommand("pull", ctx, undefined, loaders)
            : await executeCommand("pull", ctx, undefined, loaders, undefined, "home", undefined, false, {
                intent: route,
                fingerprint,
              });
        assert.equal(result.kind, "failed");
        assert.equal(notifications.length, 1);
        assert.equal(notifications[0]?.level, mode === "tui" ? "warning" : "error");
        const message = notifications[0]?.message ?? "";
        assert.match(message, /Cannot verify Pi session presence.*retry/u);
        assert.doesNotMatch(message, /Another Pi process|Settings|\/sync diff|private probe failure/u);
      }));
  }
}

test("a verified peer permits ordinary manager Pull after comparison and revalidation", () =>
  configured(async (agentDir) => {
    configureEngineHost({ ...engineHost(), hasOtherProcess: async () => true });
    const backend = new MemorySyncBackend();
    await backend.publishSnapshot(snapshot([{ path: "settings.json", content: Buffer.from("{}") }]), {
      kind: "missing",
    });
    const readHead = vi.spyOn(backend, "readHead");
    const { ctx, notifications } = createMockContext({ mode: "tui" });
    const fingerprint = syncCheckConfigFingerprint(await loadConfig("home"));
    const loaders = createSyncLoaders({
      loadSyncOperations: async () => ({
        ...(await import("../src/sync/sync-operations.js")),
        pull: (owned, options) => pull(owned, options, () => backend),
      }),
    });
    const result = await executeCommand("pull", ctx, undefined, loaders, undefined, "home", undefined, false, {
      intent: "reject-conflicts",
      fingerprint,
    });
    assert.equal(result.kind, "completed", JSON.stringify(notifications));
    assert.ok(readHead.mock.calls.length > 1);
    assert.equal(readFileSync(path.join(agentDir, "settings.json"), "utf8"), "{}");
    assert.ok(notifications.some(({ message }) => message.startsWith("Pulled ")));
    assert.ok(notifications.every(({ level }) => level === "info"));
  }));

for (const [label, route] of setupActions) {
  if (!route) continue;
  test(`unchanged ${label} dispatches the explicit reviewed setup`, async () => {
    await configured(async () => {
      await exposeAction(label);
      const choices: Array<string | undefined> = [label, undefined];
      const context = createMockContext({ mode: "rpc", select: async () => choices.shift() });
      const fingerprint = syncCheckConfigFingerprint(await loadConfig("home"));
      const calls: Array<{ route: string; setup?: string; retry?: boolean; directional?: RunRouteIntent }> = [];
      await showSyncManager(context.ctx, async (actualRoute, _signal, _commit, setup, _dialog, retry, directional) => {
        calls.push({ route: actualRoute, setup, retry, directional });
        return { kind: "completed", outcome: "cancelled" };
      });
      assert.deepEqual(calls, [
        {
          route,
          setup: "home",
          retry: label.startsWith("Retry") ? true : undefined,
          directional: route === "push" || route === "pull" ? { fingerprint, intent: "reject-conflicts" } : undefined,
        },
      ]);
    });
  });
}

for (const direction of ["push", "pull"] as const) {
  for (const stop of ["stale before Force", "stale before comparison", "session replaced", "back"] as const) {
    test(`${direction} conflict does not schedule a follow-up after ${stop}`, () =>
      configured(async () => {
        const owner = new AbortController();
        const label = direction === "push" ? "Push to remote" : "Pull from remote";
        const review = `Force ${direction}…`;
        const seen: string[][] = [];
        const context = createMockContext({
          mode: "rpc",
          select: async (_title: string, choices: string[]) => {
            seen.push(choices);
            if (seen.length === 1) return label;
            if (!choices.includes(review)) return undefined;
            if (stop === "back") return "Back";
            if (stop === "session replaced") owner.abort();
            else await updateLocalConfig((settings) => ({ ...settings, activeSyncSetup: "work" }));
            return stop === "stale before comparison" ? "Review differences" : review;
          },
        });
        const intents: Array<RunRouteIntent | undefined> = [];
        await showSyncManager(
          context.ctx,
          async (_route, _signal, _commit, _setup, _dialog, _retry, intent) => {
            intents.push(intent);
            return { kind: "destination-conflict" };
          },
          owner.signal,
        );
        assert.ok(seen.some((choices) => choices.includes(review)));
        assert.deepEqual(
          intents.map((intent) => intent?.intent),
          ["reject-conflicts"],
        );
      }));
  }
}

for (const [direction, label] of [
  ["pull", "Pull from remote"],
  ["push", "Push to remote"],
] as const) {
  test(`RPC ${direction} conflict offers a comparison and a separate Force review`, () =>
    configured(async () => {
      const force = `Force ${direction}…`;
      const choices = [label, "Review differences", force];
      const menus: string[][] = [];
      const context = createMockContext({
        mode: "rpc",
        select: async (_title: string, items: string[]) => {
          menus.push(items);
          return choices.shift();
        },
      });
      const fingerprint = syncCheckConfigFingerprint(await loadConfig("home"));
      const calls: Array<{ route: string; setup?: string; intent?: RunRouteIntent }> = [];
      await showSyncManager(context.ctx, async (route, _signal, _commit, setup, _dialog, _retry, intent) => {
        calls.push({ route, setup, intent });
        if (intent?.intent === "reject-conflicts") return { kind: "destination-conflict" };
        return { kind: "completed", outcome: route === direction ? "applied" : undefined };
      });
      assert.equal(menus.length, 3);
      assert.deepEqual(menus[1]?.slice(0, 3), ["Review differences", force, "Back"]);
      assert.deepEqual(menus[2], menus[1]);
      assert.deepEqual(calls, [
        { route: direction, setup: "home", intent: { intent: "reject-conflicts", fingerprint } },
        { route: "diff", setup: "home", intent: undefined },
        { route: direction, setup: "home", intent: { intent: "review-force", fingerprint } },
      ]);
    }));
}

for (const change of ["automatic-transfer", "connection", "included-paths", "secret-scan"] as const) {
  test(`manager refuses changed ${change} even when the active setup name is unchanged`, async () => {
    await configured(async () => {
      let selected = false;
      const context = createMockContext({
        mode: "rpc",
        select: async () => {
          if (selected) return undefined;
          selected = true;
          await updateLocalConfig((settings) => {
            const setup = settings.syncSetups.home;
            const connection = settings.storageConnections.r2;
            assert.ok(setup && !setup.sync.scope && connection?.type === "s3");
            if (change === "secret-scan") return { ...settings, skipSecretScan: true };
            if (change === "connection")
              return {
                ...settings,
                storageConnections: {
                  ...settings.storageConnections,
                  r2: { ...connection, endpoint: "https://other.example" },
                },
              };
            return {
              ...settings,
              syncSetups: {
                ...settings.syncSetups,
                home: {
                  ...setup,
                  sync: {
                    ...setup.sync,
                    ...(change === "automatic-transfer" ? { automaticTransfer: true } : { include: ["AGENTS.md"] }),
                  },
                },
              },
            };
          });
          return "Sync now";
        },
      });
      let calls = 0;
      await showSyncManager(context.ctx, async () => {
        calls += 1;
      });
      assert.equal(calls, 0);
      assert.match(context.notifications.at(-1)?.message ?? "", /Review the refreshed setup/u);
    });
  });
}

test("changing an unrelated setup does not block the reviewed current setup", async () => {
  await configured(async () => {
    let selected = false;
    const context = createMockContext({
      mode: "rpc",
      select: async () => {
        if (selected) return undefined;
        selected = true;
        await updateLocalConfig((settings) => {
          const setup = settings.syncSetups.work;
          assert.ok(setup);
          return {
            ...settings,
            syncSetups: { ...settings.syncSetups, work: { ...setup, sync: { ...setup.sync, automatic: true } } },
          };
        });
        return "Sync now";
      },
    });
    const targets: Array<string | undefined> = [];
    await showSyncManager(context.ctx, async (_route, _signal, _commit, setup) => {
      targets.push(setup);
      return { kind: "completed" };
    });
    assert.deepEqual(targets, ["home"]);
    assert.deepEqual(context.notifications, []);
  });
});

test("a stale Sync now cannot reach real syncBoth or publish the new Agent-mode setup", async () => {
  await configured(async (agentDir) => {
    const localPath = path.join(agentDir, "settings.json");
    writeFileSync(localPath, '{"theme":"dark"}\n');
    const before = readFileSync(localPath);
    const backend = new MemorySyncBackend();
    let operations = 0;
    const loaders = createSyncLoaders({
      loadSyncOperations: async () =>
        ({
          syncBoth: async (ctx, options) => {
            operations += 1;
            return syncBoth(ctx, options, () => backend);
          },
        }) as Awaited<ReturnType<ReturnType<typeof createSyncLoaders>["operations"]>>,
    });
    let selected = false;
    const context = createMockContext({
      mode: "rpc",
      select: async () => {
        if (selected) return undefined;
        selected = true;
        await updateLocalConfig((settings) => ({ ...settings, activeSyncSetup: "work" }));
        return "Sync now";
      },
    });
    await showSyncManager(context.ctx, (route, signal, onCommit, setup) =>
      executeCommand(route, context.ctx, signal, loaders, onCommit, setup),
    );
    assert.equal(operations, 0);
    assert.equal(await backend.readHead(), undefined);
    assert.deepEqual(readFileSync(localPath), before);
  });
});
