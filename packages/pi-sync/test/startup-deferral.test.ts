import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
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
import { v3S3Settings, withTempHome } from "./helpers.js";
import { deferred, inspectionFixture } from "./startup-check-helpers.js";

for (const boundary of [
  "settled",
  "still busy",
  "deadline",
  "cancelled",
  "settings",
  "journal",
  "committed",
  "unknown",
  "same message",
] as const)
  test(`startup deferral is bounded and tied to its original owner and authorization: ${boundary}`, () =>
    withTempHome(async (root) => {
      await fs.mkdir(root, { recursive: true });
      const settings = v3S3Settings();
      const home = {
        ...settings.syncSetups.home,
        sync: { include: ["AGENTS.md"], onStartup: "pull", onShutdown: "off" },
      };
      const save = () =>
        fs.writeFile(
          localConfigPath(),
          JSON.stringify({ ...settings, version: 10, debug: true, syncSetups: { home } }),
        );
      await save();
      const config = await loadConfig();
      const { ctx, statuses, notifications } = createMockContext({ mode: "rpc" });
      const session = new AbortController();
      const originalHost = engineHost();
      const presence = vi.fn(async () => false);
      configureEngineHost({ ...originalHost, hasOtherProcess: presence });
      const attention = createSyncAttentionController();
      let finished = deferred();
      let inspections = 0;
      let pulls = 0;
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
            pulls++;
            if (boundary === "committed") options.onCommit?.();
            const message = "Another Pi process uses this agent directory.";
            if (boundary === "same message") throw new Error(message);
            throw new AutomaticStop(boundary === "unknown" ? "unverified" : "waiting", message);
          },
        }),
      });
      const check = createStartupCheck(loaders, attention, 30_000, (_ctx, report) => {
        if (report.includes("background startup")) finished.resolve();
      });
      const settle = async () => {
        finished = deferred();
        check.settled(ctx);
        check.settled(ctx);
        await finished.promise;
      };
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      try {
        check.start(ctx, session.signal, config);
        await finished.promise;
        const eligible = boundary !== "committed" && boundary !== "unknown" && boundary !== "same message";
        assert.equal(statuses.get("sync") === "sync waiting", eligible);
        if (eligible) {
          assert.deepEqual(notifications, []);
          assert.equal(attention.observation(), undefined);
          check.settled(createMockContext({ mode: "rpc" }).ctx);
          assert.equal(inspections, 1);
          vi.advanceTimersByTime(29_000);
          if (boundary === "cancelled") await check.stop();
          else if (boundary === "deadline") {
            presence.mockResolvedValue(true);
            await settle();
            vi.advanceTimersByTime(1000);
            assert.equal(statuses.get("sync"), "sync skipped");
          } else {
            if (boundary === "settings") {
              home.sync.onShutdown = "push";
              await save();
            }
            if (boundary === "journal") {
              const journal = mergeJournalPath(config);
              await fs.mkdir(path.dirname(journal), { recursive: true });
              await fs.writeFile(journal, "invalid");
            }
            if (boundary === "still busy") {
              presence.mockResolvedValueOnce(true);
              await settle();
              assert.equal(statuses.get("sync"), "sync waiting");
              assert.equal(inspections, 1);
            }
            await settle();
            if (boundary === "journal") assert.equal(statuses.get("sync"), "sync recovery");
          }
        }
        check.settled(ctx);
        await check.stop();
        assert.equal(inspections, boundary === "settled" || boundary === "still busy" ? 2 : 1);
        assert.equal(pulls, inspections);
        assert.notEqual(statuses.get("sync"), "sync waiting");
        assert.equal(vi.getTimerCount(), 0);
      } finally {
        await check.stop();
        vi.useRealTimers();
        configureEngineHost(originalHost);
      }
    }));
