import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { configureEngineHost, engineHost } from "../src/engine/host.js";
import { loadConfig } from "../src/settings/config.js";
import { localConfigPath } from "../src/settings/config-file.js";
import { AutomaticStop } from "../src/sync/agent-policy.js";
import { mergeJournalPath } from "../src/sync/merge-journal.js";
import { createStartupCheck } from "../src/sync/startup-check.js";
import { createSyncLoaders } from "../src/sync/sync-loaders.js";
import { createSyncAttentionController } from "../src/ui/sync-attention.js";
import { setSyncStatus } from "../src/ui/sync-status.js";
import { v3S3Settings, withTempHome } from "./helpers.js";
import { deferred, inspectionFixture } from "./startup-check-helpers.js";

type Scenario = "peer" | "slow" | "committed" | "unknown" | "same message";

async function fixture(root: string, scenario: Scenario) {
  await fs.mkdir(root, { recursive: true });
  const settings = v3S3Settings();
  const home = {
    ...settings.syncSetups.home,
    sync: { include: ["AGENTS.md"], onStartup: "pull", onShutdown: "off" },
  };
  const save = () =>
    fs.writeFile(localConfigPath(), JSON.stringify({ ...settings, version: 10, debug: true, syncSetups: { home } }));
  await save();
  const config = await loadConfig();
  const owner = { idle: true, id: "original" };
  const { ctx, statuses, notifications } = createMockContext({ mode: "rpc", isIdle: () => owner.idle });
  Object.defineProperty((ctx as ExtensionContext).sessionManager, "getSessionId", { value: () => owner.id });
  const session = new AbortController();
  const presence = vi.fn(async () => false);
  configureEngineHost({ ...engineHost(), hasOtherProcess: presence });
  const attention = createSyncAttentionController();
  let finished = deferred();
  let inspections = 0;
  const attempts: boolean[] = [];
  const reports: string[] = [];
  const loaders = createSyncLoaders({
    loadSyncInspection: async () => ({
      inspectSync: async (config) => {
        inspections++;
        return inspectionFixture(config, { remoteChanged: true });
      },
    }),
    loadSyncOperations: async () => ({
      ...(await import("../src/sync/sync-operations.js")),
      pull: async (_ctx, options) => {
        attempts.push(Boolean(options.startupRetry));
        if (scenario === "slow") {
          vi.advanceTimersByTime(28_000);
          if (options.startupRetry) return "applied" as const;
        }
        if (scenario === "committed") options.onCommit?.();
        const message = "Another Pi process uses this agent directory.";
        if (scenario === "same message") throw new Error(message);
        throw new AutomaticStop(scenario === "unknown" ? "unverified" : "waiting", message);
      },
    }),
  });
  const check = createStartupCheck(loaders, attention, 30_000, (_ctx, report) => {
    reports.push(report);
    finished.resolve();
  });
  function settle() {
    finished = deferred();
    check.settled(ctx);
    check.settled(ctx);
    return finished.promise;
  }
  function verifyAttempts(retried: boolean) {
    assert.equal(inspections, retried ? 2 : 1);
    assert.deepEqual(attempts, retried ? [false, true] : [false]);
  }
  return {
    root,
    config,
    home,
    save,
    ctx,
    statuses,
    notifications,
    attention,
    owner,
    session,
    presence,
    check,
    settle,
    verifyAttempts,
    reports,
    initial: finished.promise,
  };
}

function exercise(run: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>, scenario: Scenario = "peer") {
  return withTempHome(async (root) => {
    const original = engineHost();
    const f = await fixture(root, scenario);
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
    try {
      f.check.start(f.ctx, f.session.signal, f.config);
      await f.initial;
      const eligible = scenario === "peer" || scenario === "slow";
      assert.equal(f.statuses.get("sync") === "sync waiting", eligible);
      if (eligible) {
        assert.deepEqual(f.notifications, [
          { message: "Sync deferred · another Pi is using this agent directory", level: "info" },
        ]);
        assert.equal(f.attention.observation()?.inspection.remoteChanged, true);
        assert.match(f.reports[0], /background startup \(stopped\)/u);
        assert.equal(vi.getTimerCount(), 1);
        f.check.settled(createMockContext({ mode: "rpc" }).ctx);
        vi.advanceTimersByTime(29_000);
        vi.setSystemTime(Date.now() + 86_400_000);
      }
      f.verifyAttempts(false);
      await run(f);
      assert.equal(vi.getTimerCount(), 0);
      f.check.settled(f.ctx);
      assert.equal(vi.getTimerCount(), 0);
      assert.equal(
        f.notifications.filter(({ message }) => message.startsWith("Sync deferred")).length,
        Number(eligible),
      );
      assert.notEqual(f.statuses.get("sync"), "sync waiting");
    } finally {
      await f.check.stop();
      vi.useRealTimers();
      configureEngineHost(original);
    }
  });
}

for (const scenario of ["committed", "unknown", "same message"] as const)
  test(`startup cannot defer on ${scenario}`, () =>
    exercise(async (f) => {
      assert.ok(f.notifications.some(({ level }) => level === "warning"));
    }, scenario));

test("slow startup, wait and retry have separate monotonic budgets", () =>
  exercise(async (f) => {
    await f.settle();
    f.verifyAttempts(true);
    assert.match(f.reports.at(-1) ?? "", /background startup \(completed\)/u);
    assert.equal(f.attention.observation(), undefined);
  }, "slow"));

test("busy events and peers do not rescan; a second deferral cannot queue again", () =>
  exercise(async (f) => {
    f.owner.idle = false;
    f.check.settled(f.ctx);
    assert.equal(f.presence.mock.calls.length, 0);
    f.owner.idle = true;
    f.presence.mockResolvedValueOnce(true);
    await f.settle();
    assert.equal(f.statuses.get("sync"), "sync waiting");
    f.verifyAttempts(false);
    await f.settle();
    f.verifyAttempts(true);
    assert.equal(f.statuses.get("sync"), "sync skipped");
    assert.equal(f.presence.mock.calls.length, 2);
  }));

for (const boundary of ["no event", "still busy", "newer status"] as const)
  test(`expiry only withdraws the owned hint: ${boundary}`, () =>
    exercise(async (f) => {
      if (boundary === "still busy") {
        f.presence.mockResolvedValue(true);
        await f.settle();
      }
      if (boundary === "newer status") setSyncStatus(f.ctx, "new status");
      vi.advanceTimersByTime(1000);
      assert.equal(f.statuses.get("sync"), boundary === "newer status" ? "new status" : undefined);
      assert.equal(f.presence.mock.calls.length, Number(boundary === "still busy"));
      f.verifyAttempts(false);
    }));

test("foreground cancellation between claiming an event and starting the probe clears the waiting hint", () =>
  exercise(async (f) => {
    f.check.settled(f.ctx);
    await f.check.stop();
    assert.equal(f.statuses.get("sync"), undefined);
    assert.equal(f.presence.mock.calls.length, 0);
    f.verifyAttempts(false);
  }));

for (const boundary of ["stop", "session changed", "abort", "interrupt", "deadline", "settled"] as const)
  test(`one in-flight presence probe is claimed and drained: ${boundary}`, () =>
    exercise(async (f) => {
      const entered = deferred();
      const release = deferred<boolean>();
      f.presence.mockImplementation(async () => {
        entered.resolve();
        return release.promise;
      });
      const done = f.settle();
      await entered.promise;
      f.check.settled(f.ctx);
      if (boundary === "deadline") vi.advanceTimersByTime(1000);
      if (boundary === "abort") f.session.abort();
      if (boundary === "session changed") f.owner.id = "replacement";
      const replaced = boundary === "abort" || boundary === "session changed";
      if (replaced) setSyncStatus(f.ctx, "replacement status");
      const drained =
        boundary === "interrupt" ? f.check.interrupt(f.ctx) : boundary === "stop" || replaced ? f.check.stop() : done;
      release.resolve(false);
      await drained;
      f.verifyAttempts(boundary === "settled");
      assert.equal(f.presence.mock.calls.length, 1);
      if (replaced) assert.equal(f.statuses.get("sync"), "replacement status");
    }));

for (const boundary of ["settings", "transaction", "journal"] as const)
  test(`pending retry is invalidated before remote reads by ${boundary}`, () =>
    exercise(async (f) => {
      if (boundary === "settings") {
        f.home.sync.onShutdown = "push";
        await f.save();
        await f.settle();
        assert.equal(f.attention.observation(), undefined);
      } else {
        const evidence =
          boundary === "journal" ? mergeJournalPath(f.config) : path.join(f.root, "pi-sync/transactions/pending");
        await fs.mkdir(path.dirname(evidence), { recursive: true });
        await fs.writeFile(evidence, "invalid");
        await f.settle();
        assert.equal(f.statuses.get("sync"), "sync recovery");
        assert.equal(await fs.readFile(evidence, "utf8"), "invalid");
      }
      f.verifyAttempts(false);
      assert.equal(f.presence.mock.calls.length, 0);
    }));
