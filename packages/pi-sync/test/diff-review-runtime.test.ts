import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import {
  DefaultResourceLoader,
  type ExtensionCommandContext,
  initTheme,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import { bindMockToolLoadout, createMockContext } from "../../../test/support.js";
import { WebDavSyncBackend } from "../src/engine/backends/webdav/webdav-backend.js";
import { loadConfig } from "../src/engine/settings/config.js";
import { statePathForConfig, writeStateForConfig } from "../src/engine/state/sync-state-store.js";
import { openDiffReview } from "../src/sync/local-diff-review.js";
import { snapshot, v3WebDavSettings, withTempHome } from "./helpers.js";
import { MockWebDavServer } from "./mock-webdav-server.js";

initTheme("dark", false);

for (const entrypoint of ["menu", "direct", "rpc"] as const) {
  test(`packaged Jiti: ${entrypoint} differences read loopback WebDAV from the Pi process`, async ({ signal }) => {
    const server = await new MockWebDavServer().start();
    try {
      await withTempHome(async (agentDir) => {
        await mkdir(agentDir, { recursive: true });
        const settings = v3WebDavSettings({ automatic: false, include: ["settings.json"] });
        settings.storageConnections.dav.url = server.url;
        const config = JSON.stringify(settings);
        const local = '{"theme":"local-fake-value"}\n';
        await writeFile(join(agentDir, "pi-sync.json"), config, { mode: 0o600 });
        await writeFile(join(agentDir, "settings.json"), local);
        const loader = new DefaultResourceLoader({
          cwd: agentDir,
          agentDir,
          settingsManager: SettingsManager.inMemory({}),
          additionalExtensionPaths: [resolve("packages/pi-sync")],
        });
        await loader.reload();
        const loaded = loader.getExtensions();
        assert.deepEqual(loaded.errors, []);
        bindMockToolLoadout(loaded.runtime);
        const extension = loaded.extensions[0];
        const command = extension?.commands.get("sync");
        assert.ok(extension && command);
        const tui = createTuiHarness({ width: 80, rows: 24 });
        let requestedOverlay = false;
        const custom: ExtensionCommandContext["ui"]["custom"] = (factory, options) => {
          if (options?.overlay) requestedOverlay = true;
          return tui.custom(factory);
        };
        const mock = createMockContext({ mode: entrypoint === "rpc" ? "rpc" : "tui", custom });
        const report = () => stripVTControlCharacters(tui.render().join("\n"));
        let running: Promise<void> | undefined;
        let finished = false;
        const waitFor = async (text: RegExp) => {
          while (!tui.isOpen || !text.test(report())) {
            signal.throwIfAborted();
            if (finished) {
              await running;
              assert.fail(`Sync closed before reaching ${text}; notifications: ${JSON.stringify(mock.notifications)}`);
            }
            await setImmediate(undefined, { signal });
          }
        };
        const fetch = vi.spyOn(globalThis, "fetch");
        try {
          for (const start of extension.handlers.get("session_start") ?? [])
            await start({ type: "session_start", reason: "startup" }, mock.ctx);
          fetch.mockClear();
          running = Promise.resolve(command.handler(entrypoint === "menu" ? "" : "diff", mock.ctx)).finally(() => {
            finished = true;
          });
          void running.catch(() => {});
          if (entrypoint === "rpc") {
            await running;
            assert.equal(tui.openCount, 0);
            assert.ok(mock.notifications.some(({ message }) => /Remote is empty[\s\S]*settings\.json/u.test(message)));
          } else {
            if (entrypoint === "menu") {
              await waitFor(/Manage sync/u);
              for (let index = 0; index < 8 && !/→ View differences/u.test(report()); index++)
                tui.press("tui.select.down");
              assert.match(report(), /→ View differences/u);
              fetch.mockClear();
              tui.press("tui.select.confirm");
            }
            await waitFor(/Local only/u);
            assert.match(report(), /settings\.json/u);
            assert.doesNotMatch(report(), /local-fake-value/u);
            tui.press("tui.select.confirm");
            await waitFor(/-\{"theme":"local-fake-value"\}/u);
            assert.equal(requestedOverlay, true);
            tui.press("tui.select.cancel");
            await waitFor(/Local only/u);
            assert.match(report(), /→ settings\.json/u);
            tui.press("ctrl+c");
            await running;
          }
          assert.ok(
            fetch.mock.calls.some(([url, init]) => String(url).startsWith(server.url) && init?.method === "GET"),
          );
          assert.equal(tui.isOpen, false);
          assert.ok(server.requests.some((request) => request.method === "GET"));
          assert.ok(server.requests.every((request) => request.method === "GET" || request.method === "PROPFIND"));
          assert.equal(await readFile(join(agentDir, "settings.json"), "utf8"), local);
          assert.equal(await readFile(join(agentDir, "pi-sync.json"), "utf8"), config);
          assert.ok(mock.notifications.every((notice) => !notice.message.includes("local-fake-value")));
        } finally {
          fetch.mockRestore();
          tui.dispose();
          try {
            for (const shutdown of extension.handlers.get("session_shutdown") ?? [])
              await shutdown({ type: "session_shutdown", reason: "reload" }, mock.ctx);
            await running?.catch(() => {});
          } finally {
            loaded.runtime.invalidate("generated comparison smoke complete");
          }
        }
      });
    } finally {
      await server.close();
    }
  });
}

async function comparisonFixture(agentDir: string, url: string) {
  const configFile = join(agentDir, "pi-sync.json");
  const file = join(agentDir, "settings.json");
  const settings = v3WebDavSettings();
  settings.storageConnections.dav.url = url;
  const writeConfig = () => writeFile(configFile, JSON.stringify(settings), { mode: 0o600 });
  await mkdir(agentDir, { recursive: true });
  await writeFile(file, '{"theme":"captured"}\n');
  await writeConfig();
  return { settings, writeConfig, file };
}

test("diff suggests a merge only with an accepted baseline for the current policy", async () => {
  const server = await new MockWebDavServer().start();
  try {
    await withTempHome(async (agentDir) => {
      await comparisonFixture(agentDir, server.url);
      const config = await loadConfig();
      assert.equal(config.backend.type, "webdav");
      const remote = snapshot([{ path: "settings.json", content: Buffer.from("{}") }]);
      await new WebDavSyncBackend(config.backend).publishSnapshot(
        { ...remote, profile: config.snapshotIdentity, selection: { version: 1, include: ["settings.json"] } },
        { kind: "missing" },
      );
      const { ctx } = createMockContext({ mode: "tui" });
      const check = async (expected: boolean) => {
        const review = await openDiffReview(ctx, undefined, undefined);
        assert.equal(review.kind, "review");
        try {
          assert.equal(review.files[0]?.path, "settings.json");
          assert.equal(review.lines.join("\n").includes("/sync → Sync…"), expected);
        } finally {
          await review.close();
        }
      };
      await check(false);
      const state = {
        version: 2,
        profile: config.snapshotIdentity,
        lastAppliedSnapshot: remote.id,
        lastFileHashes: {},
      };
      await writeStateForConfig(config, { ...state, include: ["AGENTS.md"] });
      await check(false);
      await writeStateForConfig(config, { ...state, include: ["settings.json"] });
      await check(true);
      await writeFile(statePathForConfig(config), "invalid JSON");
      await check(false);
    });
  } finally {
    await server.close();
  }
});

test("local review keeps the captured bytes, and rejects changed setup and session bindings", async () => {
  const server = await new MockWebDavServer().start();
  const owner = new AbortController();
  try {
    await withTempHome(async (agentDir) => {
      const { settings, writeConfig, file } = await comparisonFixture(agentDir, server.url);
      const sessionDir = join(agentDir, "active-sessions");
      const originalDir = join(agentDir, "session-root");
      const otherDir = join(agentDir, "another-session-root");
      await Promise.all([mkdir(originalDir), mkdir(otherDir)]);
      await symlink(originalDir, sessionDir, "junction");
      let id = "first";
      const { ctx } = createMockContext({
        mode: "tui",
        sessionManager: { getSessionId: () => id, getSessionDir: () => sessionDir },
      });
      const mismatched = await openDiffReview(ctx, "home", "0".repeat(64), undefined, owner.signal);
      assert.deepEqual(mismatched, { kind: "unavailable", message: "The sync setup changed. Reopen the review." });
      assert.deepEqual(server.requests, []);

      const loader = new AbortController();
      const review = await openDiffReview(ctx, "home", undefined, loader.signal, owner.signal);
      assert.equal(review.kind, "review");
      const row = review.files[0];
      assert.ok(row);
      loader.abort();
      await writeFile(file, '{"theme":"after capture"}\n');
      assert.deepEqual(await review.read(row.id), {
        kind: "diff",
        content: '--- Local\n+++ Remote\n@@ -1 +0,0 @@\n-{"theme":"captured"}\n',
      });
      settings.syncSetups.home.storage.path = "pi-sync/moved";
      await writeConfig();
      assert.deepEqual(await review.read(row.id), { kind: "stale" });
      await review.close();

      const replacement = await openDiffReview(ctx, undefined, undefined, undefined, owner.signal);
      assert.equal(replacement.kind, "review");
      const replacementRow = replacement.files[0];
      assert.ok(replacementRow);
      id = "second";
      assert.deepEqual(await replacement.read(replacementRow.id), { kind: "stale" });
      await replacement.close();

      const retargeted = await openDiffReview(ctx, undefined, undefined, undefined, owner.signal);
      assert.equal(retargeted.kind, "review");
      const retargetedRow = retargeted.files[0];
      assert.ok(retargetedRow);
      await unlink(sessionDir);
      await symlink(otherDir, sessionDir, "junction");
      assert.deepEqual(await retargeted.read(retargetedRow.id), { kind: "stale" });
      await retargeted.close();
    });
  } finally {
    owner.abort();
    await server.close();
  }
});

test("a replacement review cancels a pending local WebDAV capture without closing the new review", async ({
  signal,
}) => {
  const ready = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  let held = false;
  const server = await new MockWebDavServer({
    async beforeRequest({ method }, requestSignal) {
      if (method !== "GET" || held) return;
      held = true;
      ready.resolve(requestSignal);
      await release.promise;
    },
  }).start();
  const owner = new AbortController();
  try {
    await withTempHome(async (agentDir) => {
      await comparisonFixture(agentDir, server.url);
      const { ctx } = createMockContext({ mode: "tui" });
      const opening = openDiffReview(ctx, undefined, undefined, signal, owner.signal);
      const cancelled = assert.rejects(opening, { name: "AbortError" });
      const firstRequest = await Promise.race([
        ready.promise,
        cancelled.then(() => assert.fail("Capture did not start")),
      ]);
      const disconnected = firstRequest.aborted ? Promise.resolve() : once(firstRequest, "abort", { signal });
      const [replacement] = await Promise.all([
        openDiffReview(ctx, undefined, undefined, signal, owner.signal),
        cancelled,
        disconnected,
      ]);
      assert.equal(replacement.kind, "review");
      const row = replacement.files[0];
      assert.ok(row);
      assert.equal((await replacement.read(row.id)).kind, "diff");
      owner.abort();
      assert.deepEqual(await replacement.read(row.id), { kind: "stale" });
      await replacement.close();
    });
  } finally {
    release.resolve();
    owner.abort();
    await server.close();
  }
});
