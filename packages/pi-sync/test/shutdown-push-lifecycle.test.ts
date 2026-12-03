import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import sync from "../src/sync.js";
import { v3WebDavSettings, withTempHome } from "./helpers.js";
import { MockWebDavServer } from "./mock-webdav-server.js";

const cases = [
  { reason: "new", mode: "rpc", enabled: true, sessions: true, pushes: true },
  { reason: "resume", mode: "tui", enabled: true, sessions: true, pushes: true },
  { reason: "fork", mode: "rpc", enabled: true, sessions: true, pushes: true },
  { reason: "quit", mode: "rpc", enabled: true, sessions: true, pushes: true },
  { reason: "reload", mode: "rpc", enabled: true, sessions: true, pushes: false },
  { reason: "resume", mode: "rpc", enabled: false, sessions: true, pushes: false },
  { reason: "fork", mode: "rpc", enabled: true, sessions: false, pushes: false },
  { reason: "fork", mode: "print", enabled: true, sessions: true, pushes: false },
  { reason: "fork", mode: "json", enabled: true, sessions: true, pushes: false },
] as const;

for (const { reason, mode, enabled, sessions, pushes } of cases) {
  test(`${reason} in ${mode} ${pushes ? "publishes once" : "does not publish"} (automatic: ${enabled}, sessions: ${sessions})`, () =>
    withTempHome(async (root) => {
      const storage = await new MockWebDavServer().start();
      try {
        const sessionDir = path.join(root, "sessions", "project");
        await fs.mkdir(sessionDir, { recursive: true });
        const file = path.join(sessionDir, "outgoing.jsonl");
        const target = path.join(sessionDir, "incoming.jsonl");
        await fs.writeFile(
          file,
          `${JSON.stringify({ type: "session", version: 3, id: "outgoing", cwd: root, timestamp: "2026-01-01T00:00:00.000Z" })}\n`,
        );
        await fs.writeFile(path.join(root, "AGENTS.md"), "Test instructions.\n");
        const settings = v3WebDavSettings({ include: sessions ? ["AGENTS.md", "sessions"] : ["AGENTS.md"] });
        settings.storageConnections.dav.url = storage.url;
        const settingsFile = path.join(root, "pi-sync.json");
        const save = () => fs.writeFile(settingsFile, JSON.stringify(settings), { mode: 0o600 });
        await save();
        const mock = createMockPi();
        sync(mock.pi);
        let prompts = 0;
        const { ctx } = createMockContext({
          mode,
          confirm: async () => {
            prompts++;
            return false;
          },
          sessionManager: {
            getSessionFile: () => file,
            getSessionDir: () => sessionDir,
            getSessionId: () => "outgoing",
          },
        });
        await mock.events.get("session_start")?.[0]?.({ type: "session_start", reason: "startup" }, ctx);
        settings.syncSetups.home.sync.automatic = enabled;
        await save();
        if (reason === "new" || reason === "resume" || reason === "fork") {
          const type = reason === "fork" ? "session_before_fork" : "session_before_switch";
          const result = await mock.events.get(type)?.[0]?.(
            { type, reason, targetSessionFile: reason === "resume" ? target : undefined },
            ctx,
          );
          assert.equal(result, undefined);
        }
        const shutdown = mock.events.get("session_shutdown")?.[0];
        assert.ok(shutdown);
        const event = { type: "session_shutdown", reason, targetSessionFile: target };
        await Promise.all([shutdown(event, ctx), shutdown(event, ctx)]);
        const headWrites = storage.requests.filter(
          ({ method, path }) => method === "PUT" && path.endsWith("/latest.json"),
        );
        assert.equal(headWrites.length, pushes ? 1 : 0);
        assert.equal(prompts, 0);
      } finally {
        await storage.close();
      }
    }));
}
