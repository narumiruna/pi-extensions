import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import type { CommandOptions } from "../src/commands/command-types.js";
import { WebDavSyncBackend } from "../src/engine/backends/webdav/webdav-backend.js";
import { loadConfig } from "../src/engine/settings/config.js";
import { localConfigPath } from "../src/engine/settings/config-file.js";
import { diff, doctor, history, pull, push, rollback, status, syncBoth } from "../src/engine/sync/sync-operations.js";
import { withEngineFixtureHost } from "./engine-host.js";
import { snapshot, v3WebDavSettings, withTempHome } from "./helpers.js";
import { MockWebDavServer } from "./mock-webdav-server.js";

function options(args: string[] = []): CommandOptions {
  return {
    yes: true,
    force: false,
    stale: false,
    silent: false,
    reload: false,
    auto: false,
    args,
  };
}

for (const decision of ["decline", "change setup", "approve"] as const) {
  test(`History repair with a missing WebDAV entry: ${decision}`, async () => {
    const server = await new MockWebDavServer({ failHistoryPut: true }).start();
    try {
      await withTempHome(async (agentDir) => {
        mkdirSync(agentDir, { recursive: true });
        const settings = v3WebDavSettings();
        settings.storageConnections.dav.url = server.url;
        writeFileSync(localConfigPath(), JSON.stringify(settings));
        const config = await loadConfig();
        assert.equal(config.backend.type, "webdav");
        const backend = new WebDavSyncBackend(config.backend);
        const { head } = await backend.publishSnapshot(
          { ...snapshot([]), profile: config.snapshotIdentity },
          { kind: "missing" },
        );
        assert.deepEqual(await backend.listHistory(), []);
        server.options.failHistoryPut = false;
        server.requests.length = 0;

        const { ctx } = createMockContext({ mode: "rpc" });
        const onCommit = vi.fn();
        const reviewed: string[] = [];
        const run = withEngineFixtureHost(() => history(ctx, { ...options(), onCommit }), {
          history: async (_ctx, request) => {
            assert.equal(request.repair, true);
            return "repair";
          },
          review: async (_ctx, request) => {
            assert.equal(request.kind, "history-repair");
            reviewed.push(request.snapshot);
            if (decision === "change setup") {
              settings.syncSetups.home.storage.path = "pi-sync/other";
              writeFileSync(localConfigPath(), JSON.stringify(settings));
            }
            return decision !== "decline";
          },
        });
        if (decision === "change setup") await assert.rejects(run, /setup settings changed/);
        else await run;

        assert.deepEqual(reviewed, [head.snapshotId]);
        const approved = decision === "approve";
        assert.equal(onCommit.mock.calls.length, approved ? 1 : 0);
        if (!approved) assert.ok(server.requests.every(({ method }) => method === "GET"));
        assert.deepEqual(
          (await backend.listHistory()).map((entry) => entry.snapshotId),
          approved ? [head.snapshotId] : [],
        );
        assert.deepEqual(await backend.readHead(), head);
      });
    } finally {
      await server.close();
    }
  });
}

test("all backend-neutral sync routes operate against a WebDAV target", async () => {
  const server = await new MockWebDavServer().start();
  try {
    await withTempHome(async (agentDir) => {
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(path.join(agentDir, "settings.json"), '{"theme":"dark"}\n');
      writeFileSync(
        localConfigPath(),
        JSON.stringify({
          version: 3,
          activeSyncSetup: "home",
          onSwitch: "ask-before-pull",
          storageConnections: {
            dav: {
              type: "webdav",
              url: server.url,
              credentials: { username: "user", password: "pass" },
            },
          },
          syncSetups: {
            home: {
              storage: { connection: "dav", path: "pi-sync/home" },
              sync: { include: ["settings.json"], automatic: true },
            },
          },
        }),
      );
      const { ctx, notifications } = createMockContext({ hasUI: true });
      await doctor(ctx, options());
      await status(ctx, options());
      await diff(ctx, options());
      await push(ctx, options());
      const pointer = JSON.parse(server.resources.get("/dav/pi-sync/home/latest.json")?.toString("utf8") ?? "null") as {
        snapshot: string;
      };
      assert.ok(pointer.snapshot);
      await history(ctx, options());
      writeFileSync(path.join(agentDir, "settings.json"), '{"theme":"light"}\n');
      await pull(ctx, options());
      assert.equal(readFileSync(path.join(agentDir, "settings.json"), "utf8"), '{"theme":"dark"}\n');
      await syncBoth(ctx, options());
      await rollback(ctx, options([pointer.snapshot]));
      const output = notifications.map((item) => item.message).join("\n");
      assert.match(output, /WebDAV|snapshot/iu);
      assert.doesNotMatch(output, /password: pass/u);
    });
  } finally {
    await server.close();
  }
});
