import assert from "node:assert/strict";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { afterEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { configFromSettings } from "../src/engine/settings/config.js";
import { validateSettingsDocument } from "../src/engine/settings/settings-validation.js";
import { registerPiSyncDebug } from "../src/sync/debug-tool.js";
import { v3WebDavSettings } from "./data-fixtures.js";
import { withTempHome } from "./helpers.js";
import { deferred } from "./startup-check-helpers.js";

const settingsPath = "../src/engine/settings/config.js";
const inspectionPath = "../src/sync/sync-inspection.js";
const executionPath = "../src/sync/debug-tool-execution.js";

afterEach(() => {
  vi.doUnmock(settingsPath);
  vi.doUnmock(inspectionPath);
  vi.doUnmock(executionPath);
  vi.resetModules();
});

function fixture(root: string, mode: "tui" | "print" | "json" = "tui") {
  const pi = createMockPi({ activeTools: ["read", "edit"] });
  const { ctx } = createMockContext({ hasUI: mode === "tui", mode });
  const context = ctx as ExtensionToolContext;
  let config = configFromSettings(validateSettingsDocument({ ...v3WebDavSettings(), debug: true }));
  const controller = new AbortController();
  const inspectSync = vi.fn();
  const loadConfigForCheck = vi.fn(async () => config);
  vi.doMock(settingsPath, async (original) => ({ ...(await original<object>()), loadConfigForCheck }));
  vi.doMock(inspectionPath, () => ({ inspectSync }));
  let current: { owner: { root: string }; controller: AbortController } | undefined = { owner: { root }, controller };
  const run = vi.fn();
  const expose = registerPiSyncDebug(
    pi.pi,
    () => current,
    (_owner, ctx, action) => {
      run();
      return action(ctx);
    },
  );
  const tool = pi.tools.find(({ name }) => name === "pi_sync_debug");
  assert.ok(tool);
  const execute = tool.execute as (
    id: string,
    parameters: unknown,
    signal: AbortSignal | undefined,
    update: undefined,
    ctx: ExtensionToolContext,
  ) => Promise<unknown>;
  return {
    pi,
    expose,
    run,
    inspectSync,
    loadConfigForCheck,
    controller,
    changeSetup() {
      const changed = v3WebDavSettings();
      changed.syncSetups.home.storage.path = "another/path";
      config = configFromSettings(validateSettingsDocument({ ...changed, debug: true }));
    },
    replaceOwner() {
      current = undefined;
    },
    recheck: (signal?: AbortSignal) => execute("test", { action: "recheck" }, signal, undefined, context),
  };
}

test("tool activation changes only the owned name at the session boundary", () =>
  withTempHome(async (root) => {
    const harness = fixture(root);
    assert.deepEqual(harness.pi.rawPi.getActiveTools(), ["read", "edit"]);
    harness.expose(true);
    harness.expose(true);
    assert.deepEqual(harness.pi.rawPi.getActiveTools(), ["read", "edit", "pi_sync_debug"]);
    harness.pi.rawPi.setActiveTools(["edit", "pi_sync_debug", "read"]);
    harness.expose(false);
    assert.deepEqual(harness.pi.rawPi.getActiveTools(), ["edit", "read"]);
  }));

test.each(["owner", "cancelled"] as const)("%s during the settings read prevents remote inspection", (changed) =>
  withTempHome(async (root) => {
    const harness = fixture(root);
    harness.loadConfigForCheck.mockImplementationOnce(async () => {
      if (changed === "owner") harness.replaceOwner();
      else harness.controller.abort();
      return configFromSettings(validateSettingsDocument(v3WebDavSettings()));
    });
    await assert.rejects(harness.recheck(), changed === "owner" ? /session was replaced/u : { name: "AbortError" });
    assert.equal(harness.inspectSync.mock.calls.length, 0);
  }),
);

test.each(["setup", "owner", "tool cancelled", "session shut down"] as const)(
  "%s during inspection prevents delivery of a stale result",
  (changed) =>
    withTempHome(async (root) => {
      const harness = fixture(root);
      const toolAbort = new AbortController();
      harness.inspectSync.mockImplementationOnce(async (_config, _options, signal: AbortSignal) => {
        if (changed === "setup") harness.changeSetup();
        else if (changed === "owner") harness.replaceOwner();
        else {
          if (changed === "tool cancelled") toolAbort.abort();
          else harness.controller.abort();
          assert.equal(signal.aborted, true);
        }
      });
      const expected =
        changed === "setup"
          ? /setup changed during recheck/u
          : changed === "owner"
            ? /session was replaced/u
            : { name: "AbortError" };
      await assert.rejects(harness.recheck(toolAbort.signal), expected);
      assert.equal(harness.inspectSync.mock.calls.length, 1);
    }),
);

test.each(["owner replaced", "tool cancelled", "session shut down", "load failed"] as const)(
  "%s during first debug tool import prevents execution",
  (boundary) =>
    withTempHome(async (root) => {
      const entered = deferred();
      const release = deferred();
      const executeDebugTool = vi.fn();
      vi.doMock(executionPath, async () => {
        entered.resolve();
        await release.promise;
        if (boundary === "load failed") throw new Error("private path in import failure");
        return { executeDebugTool };
      });
      const harness = fixture(root);
      const abort = new AbortController();
      const expected =
        boundary === "owner replaced"
          ? /session was replaced/u
          : boundary === "load failed"
            ? { message: "Pi Sync debug could not load." }
            : { name: "AbortError" };
      const pending = assert.rejects(harness.recheck(abort.signal), expected);
      try {
        await Promise.race([entered.promise, pending.then(() => assert.fail("Import was not reached."))]);
        if (boundary === "owner replaced") harness.replaceOwner();
        if (boundary === "tool cancelled") abort.abort();
        if (boundary === "session shut down") harness.controller.abort();
        release.resolve();
        await pending;
        assert.equal(executeDebugTool.mock.calls.length, 0);
        assert.equal(harness.run.mock.calls.length, 0);
      } finally {
        release.resolve();
        await pending;
      }
    }),
);

test.each(["print", "json"] as const)("a forced call in %s mode does not read settings", (mode) =>
  withTempHome(async (root) => {
    const harness = fixture(root, mode);
    await assert.rejects(harness.recheck(), /requires an interactive session/u);
    assert.equal(harness.run.mock.calls.length, 0);
  }),
);
