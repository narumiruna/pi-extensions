import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { readActiveLocalConfigDocumentForRepair } from "../src/engine/settings/config-file.js";
import { v3S3Settings, withTempHome } from "./helpers.js";

const catalog = { version: 3, onSwitch: "switch-only", storageConnections: {}, syncSetups: {} };

const cases = [
  { name: "absent agent root" },
  { name: "empty setup", file: "pi-sync.json", raw: JSON.stringify(catalog) },
  { name: "unsupported document", file: "pi-sync.json", raw: '{"version":99,"future":{"keep":true}}\n' },
  { name: "malformed document", file: "pi-sync.json", raw: "{ unfinished", malformed: true },
  { name: "legacy filename", file: "pi-sync.local.json", raw: JSON.stringify(v3S3Settings()) },
] as const;

test.each(cases)("read-only settings inspection preserves $name", (row) =>
  withTempHome(async (agentDir) => {
    if ("file" in row) {
      await fs.mkdir(agentDir, { recursive: true });
      await fs.writeFile(path.join(agentDir, row.file), row.raw, { mode: 0o600 });
      if ("malformed" in row) await assert.rejects(readActiveLocalConfigDocumentForRepair());
      else assert.deepEqual((await readActiveLocalConfigDocumentForRepair())?.parsed, JSON.parse(row.raw));
      assert.equal(await fs.readFile(path.join(agentDir, row.file), "utf8"), row.raw);
      assert.deepEqual(await fs.readdir(agentDir), [row.file]);
    } else {
      assert.equal(await readActiveLocalConfigDocumentForRepair(), undefined);
      await assert.rejects(fs.stat(agentDir), { code: "ENOENT" });
    }
  }),
);

test.each([false, true])("empty catalog applies debug=%s on startup and reload", (debug) =>
  withTempHome(async (agentDir) => {
    await fs.mkdir(agentDir, { recursive: true });
    const file = path.join(agentDir, "pi-sync.json");
    await fs.writeFile(file, JSON.stringify({ ...catalog, debug }), { mode: 0o600 });
    const { default: sync } = await import("../src/sync-extension.js");
    const mock = createMockPi({ activeTools: ["read", "edit"] });
    const context = createMockContext({ mode: "rpc" });
    const start = () => mock.events.get("session_start")?.[0]?.({ reason: "reload" }, context.ctx);
    const shutdown = () => mock.events.get("session_shutdown")?.[0]?.({ reason: "reload" }, context.ctx);
    const active = (enabled: boolean) => (enabled ? ["read", "edit", "pi_sync_debug"] : ["read", "edit"]);
    sync(mock.pi);
    try {
      await start();
      assert.deepEqual(mock.rawPi.getActiveTools(), active(debug));
      await fs.writeFile(file, JSON.stringify({ ...catalog, debug: !debug }));
      assert.deepEqual(mock.rawPi.getActiveTools(), active(debug));
      await shutdown();
      await start();
      assert.deepEqual(mock.rawPi.getActiveTools(), active(!debug));
    } finally {
      await shutdown();
    }
  }),
);

test("a relative agent directory supports a side-effect-free settings read", () =>
  withTempHome(async (agentDir) => {
    process.env.PI_CODING_AGENT_DIR = path.relative(process.cwd(), agentDir);
    assert.equal(await readActiveLocalConfigDocumentForRepair(), undefined);
    await assert.rejects(fs.stat(agentDir), { code: "ENOENT" });
  }));
