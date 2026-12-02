import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import { inspectSync } from "@narumitw/pi-sync-daemon/engine/sync/sync-inspection";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { loadConfig, loadConfigForCheck, syncCheckConfigFingerprint } from "../src/settings/config.js";
import { legacyLocalConfigPath, localConfigPath } from "../src/settings/config-file.js";
import { localConfigTemplate, updateLocalConfig } from "../src/settings/settings-store.js";
import { validateSettingsDocument } from "../src/settings/settings-validation.js";
import { createStartupTimings } from "../src/sync/startup-timings.js";
import { STARTUP_TIMING_ENTRY, type StartupTimingEntry } from "../src/ui/startup-timings-entry.js";
import { adoptFixtureRoot } from "./daemon-test-helpers.js";
import { v3S3Settings, withTempHome } from "./helpers.js";
import { contextUi, deferred, inspectionFixture, observeCheckCompletion } from "./startup-check-helpers.js";

function reports(context: ReturnType<typeof createMockContext>, mock?: ReturnType<typeof createMockPi>) {
  return [
    ...context.notifications.filter((entry) => entry.message.startsWith("pi-sync debug:")),
    ...(mock?.entries
      .filter((entry) => entry.customType === STARTUP_TIMING_ENTRY)
      .map((entry) => ({ message: (entry.data as StartupTimingEntry).report })) ?? []),
  ];
}

function assertCompletedTimingReport(report: string | undefined, scope: string, stages: string[]) {
  assert.deepEqual(
    report?.split("\n").map((line) => line.replace(/(?<=: )\d+\.\d ms$/u, "<duration>")),
    [`pi-sync debug: ${scope} (completed)`, ...[...stages, "total"].map((stage) => `${stage}: <duration>`)],
  );
}

async function configured(
  debug: boolean | undefined,
  run: () => Promise<void>,
  { transfer = false, legacy = false } = {},
) {
  await withTempHome(async (root) => {
    await fs.mkdir(root, { recursive: true });
    const settings = { ...v3S3Settings({ automatic: true }), debug };
    Object.assign(settings.syncSetups.home.sync, { automaticTransfer: transfer });
    await fs.writeFile(legacy ? legacyLocalConfigPath() : localConfigPath(), JSON.stringify(settings), { mode: 0o600 });
    await fs.writeFile(path.join(root, "settings.json"), "{}\n");
    await adoptFixtureRoot(root);
    await run();
  });
}

test("debug defaults false, accepts only booleans, and preserves unknown fields on save", async () => {
  assert.equal(localConfigTemplate().debug, false);
  for (const value of ["true", 1, null, {}, []]) {
    assert.throws(() => validateSettingsDocument({ ...v3S3Settings(), debug: value }), /debug must be boolean/u);
  }
  await configured(undefined, async () => {
    const before = await loadConfig();
    assert.equal(before.debug, false);
    await updateLocalConfig((settings) => ({ ...settings, debug: true, futureField: { keep: true } }));
    const enabled = await loadConfigForCheck();
    assert.equal(enabled.debug, true);
    assert.equal(syncCheckConfigFingerprint(enabled), syncCheckConfigFingerprint(before));
    await updateLocalConfig((settings) => ({ ...settings, debug: false }));
    assert.equal((await loadConfig()).debug, false);
    assert.deepEqual(JSON.parse(await fs.readFile(localConfigPath(), "utf8")).futureField, { keep: true });
  });
});

test("monotonic timings retain the original error but publish no error text", async () => {
  let now = 100;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const timings = createStartupTimings();
    const error = new Error("secret-key https://private.example/path\u001b[2J");
    await assert.rejects(
      timings.measure("remote head", () => {
        now = 125;
        throw error;
      }),
      (caught) => caught === error,
    );
    now = 140;
    const context = createMockContext({ mode: "rpc" });
    timings.publish(context.ctx, true, new AbortController().signal, "background startup", "stopped");
    assert.equal(reports(context).length, 1);
    assert.match(reports(context)[0]?.message ?? "", /remote head: 25\.0 ms \(interrupted\).*total: 40\.0 ms/su);
    assert.doesNotMatch(reports(context)[0]?.message ?? "", /secret|private/u);
    assert.equal(reports(context)[0]?.message.includes("\u001b"), false);
    contextUi(context.ctx).notify = () => {
      throw new Error("UI disposed");
    };
    assert.doesNotThrow(() => timings.publish(context.ctx, true, new AbortController().signal, "background startup"));
  } finally {
    clock.mockRestore();
  }
});

test("repeated transfer stages aggregate durations and counts without losing interruption", async () => {
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const timings = createStartupTimings();
    for (let index = 0; index < 100; index++) {
      await timings.measure("transfer remote head", () => {
        now += 2;
      });
    }
    await assert.rejects(
      timings.measure("transfer remote head", () => {
        now += 3;
        throw new Error("private");
      }),
    );
    const context = createMockContext({ mode: "rpc" });
    timings.publish(context.ctx, true, new AbortController().signal, "background startup", "stopped");
    const report = reports(context)[0]?.message ?? "";
    assert.match(report, /transfer remote head: 203\.0 ms \(101 calls\) \(interrupted\)/u);
    assert.equal(report.split("\n").length, 3, "retries do not produce unbounded output");
    assert.doesNotMatch(report, /private/u);
  } finally {
    clock.mockRestore();
  }
});

for (const debug of [undefined, false, true]) {
  for (const mode of ["tui", "rpc", "print", "json"] as const) {
    test(`startup debug=${debug} in ${mode} only reports through supported UI`, async () => {
      await configured(
        debug,
        async () => {
          const { default: sync } = await import("../src/sync-extension.js");
          const mock = createMockPi();
          const context = createMockContext({ mode });
          const { completed } = observeCheckCompletion(context.ctx);
          let finished = false;
          void completed.then(async () => {
            // Let the final report continuation run after the completion status is set.
            await setImmediate();
            finished = true;
          });
          sync(mock.pi, { loadSyncInspection: async () => ({ inspectSync: (config) => inspectionFixture(config) }) });
          const interactive = mode === "tui" || mode === "rpc";
          try {
            await mock.events.get("session_start")?.[0]?.({}, context.ctx);
            if (interactive)
              await vi.waitFor(() => assert.ok(finished, "startup check did not finish"), { timeout: 3_000 });
            const enabled = debug === true && interactive;
            const output = reports(context, mock);
            assert.equal(output.length, enabled ? 2 : 0);
            assert.equal(mock.entries.length, enabled && mode === "tui" ? 2 : 0);
            if (enabled) {
              assertCompletedTimingReport(output[0]?.message, "local initialization", [
                "transaction recovery",
                "settings read",
                "config resolution",
              ]);
              assertCompletedTimingReport(output[1]?.message, "background startup", [
                "inspection import",
                "inspection and guards",
              ]);
            }
          } finally {
            await mock.events.get("session_shutdown")?.[0]?.({ reason: "reload" }, context.ctx);
          }
        },
        // The daemon cannot bootstrap a legacy document: it must queue initialization to migrate it.
        { legacy: true },
      );
    });
  }
}

for (const mode of ["tui", "rpc"] as const) {
  test(`accepted startup bootstrap reports only settings read and total in ${mode}`, async () => {
    await withTempHome(async (root) => {
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(localConfigPath(), JSON.stringify({ ...v3S3Settings(), debug: true }), { mode: 0o600 });
      const { PiDaemonClient } = await import("../src/daemon/pi-client.js");
      const { default: sync } = await import("../src/sync-extension.js");
      const bootstrap = vi.spyOn(PiDaemonClient.prototype, "tryStartupBootstrap").mockResolvedValue(true);
      const mock = createMockPi();
      const context = createMockContext({ mode });
      try {
        sync(mock.pi);
        await mock.events.get("session_start")?.[0]?.({}, context.ctx);
        assert.equal(bootstrap.mock.calls.length, 1);
        const output = reports(context, mock);
        assert.equal(output.length, 1);
        assert.equal(mock.entries.length, mode === "tui" ? 1 : 0);
        assertCompletedTimingReport(output[0]?.message, "local initialization", ["settings read"]);
      } finally {
        bootstrap.mockRestore();
        await mock.events.get("session_shutdown")?.[0]?.({ reason: "reload" }, context.ctx);
      }
    });
  });
}

test("startup reports uncertain readiness after retiring the current client", async () => {
  await withTempHome(async (root) => {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(localConfigPath(), JSON.stringify(v3S3Settings()), { mode: 0o600 });
    const { PiDaemonClient } = await import("../src/daemon/pi-client.js");
    const { default: sync } = await import("../src/sync-extension.js");
    const bootstrap = vi.spyOn(PiDaemonClient.prototype, "tryStartupBootstrap").mockImplementation(async function (
      this: InstanceType<typeof PiDaemonClient>,
    ) {
      await this.dispose();
      throw new Error("Startup readiness is uncertain; reconcile the daemon before reconnecting.");
    });
    const mock = createMockPi();
    const context = createMockContext({ mode: "tui" });
    const loadCommandHandler = vi.fn(async () => {
      throw new Error("Unexpected command load after retirement");
    });
    try {
      sync(mock.pi, { loadCommandHandler });
      await mock.events.get("session_start")?.[0]?.({}, context.ctx);
      assert.equal(bootstrap.mock.calls.length, 1);
      assert.ok(context.notifications.some(({ message }) => message.includes("Startup readiness is uncertain")));
      const command = mock.commands.get("sync");
      assert.ok(command);
      await command.handler("daemon status", context.ctx);
      assert.match(context.notifications.at(-1)?.message ?? "", /session binding is unavailable.*\/reload/u);
      assert.equal(loadCommandHandler.mock.calls.length, 0);
    } finally {
      bootstrap.mockRestore();
      await mock.events.get("session_shutdown")?.[0]?.({ reason: "reload" }, context.ctx);
    }
  });
});

test("inspection measures backend, snapshot, state, and remote head separately without writing files", async () => {
  await configured(true, async () => {
    const config = await loadConfig();
    const timings = createStartupTimings();
    await inspectSync(
      config,
      { include: config.include },
      undefined,
      async () =>
        ({
          readHead: async () => undefined,
          destination: "private destination",
          capability: "read-check-write-verify",
        }) as never,
      timings,
    );
    const context = createMockContext({ mode: "rpc" });
    timings.publish(context.ctx, true, new AbortController().signal, "background startup");
    const report = reports(context)[0]?.message ?? "";
    for (const label of ["backend initialization", "local snapshot", "sync state read", "remote head"]) {
      assert.ok(report.includes(`${label}:`), report);
    }
    assert.doesNotMatch(report, /private destination/u);
  });
});

for (const boundary of ["replacement", "shutdown"] as const) {
  test(`late startup report is suppressed after ${boundary}`, async () => {
    await configured(true, async () => {
      const { default: sync } = await import("../src/sync-extension.js");
      const entered = deferred();
      const release = deferred();
      const mock = createMockPi();
      sync(mock.pi, {
        loadSyncInspection: async () => ({
          inspectSync: async (config) => {
            entered.resolve();
            await release.promise;
            return inspectionFixture(config);
          },
        }),
      });
      const old = createMockContext({ mode: "rpc" });
      await mock.events.get("session_start")?.[0]?.({}, old.ctx);
      await entered.promise;
      assert.equal(reports(old).length, 1);
      const next = createMockContext({ mode: "rpc" });
      const ending =
        boundary === "shutdown"
          ? mock.events.get("session_shutdown")?.[0]?.({ reason: "reload" }, old.ctx)
          : mock.events.get("session_start")?.[0]?.({}, next.ctx);
      release.resolve();
      await ending;
      assert.equal(reports(old).length, 1, "no background report reaches the old session");
      await mock.events.get("session_shutdown")?.[0]?.({ reason: "reload" }, next.ctx);
    });
  });
}

for (const fail of [false, true]) {
  test(`automatic transfer ${fail ? "failure" : "completion"} includes its lazy import and duration`, async () => {
    await configured(
      true,
      async () => {
        const { default: sync } = await import("../src/sync-extension.js");
        const mock = createMockPi();
        const context = createMockContext({ mode: "rpc" });
        const completed = deferred();
        const ui = contextUi(context.ctx);
        const notify = ui.notify.bind(ui);
        ui.notify = (message, type) => {
          notify(message, type);
          if (message.startsWith("pi-sync debug: background")) completed.resolve();
        };
        sync(mock.pi, {
          loadSyncInspection: async () => ({ inspectSync: (config) => inspectionFixture(config) }),
          loadSyncOperations: async () =>
            ({
              syncBoth: async () => {
                if (fail) throw new Error("transfer failed");
              },
            }) as never,
        });
        await mock.events.get("session_start")?.[0]?.({}, context.ctx);
        await completed.promise;
        const report = reports(context)[1]?.message ?? "";
        assert.match(report, /operations import:.*automatic transfer:/su);
        assert.ok(report.includes(fail ? "(stopped)" : "(completed)"), report);
        assert.equal(report.includes("(interrupted)"), fail);
        await mock.events.get("session_shutdown")?.[0]?.({ reason: "reload" }, context.ctx);
      },
      { transfer: true },
    );
  });
}

test("missing settings with debug absent create no files", async () => {
  await withTempHome(async (root) => {
    const { default: sync } = await import("../src/sync-extension.js");
    const mock = createMockPi();
    sync(mock.pi);
    const context = createMockContext({ mode: "rpc" });
    await mock.events.get("session_start")?.[0]?.({}, context.ctx);
    assert.deepEqual(reports(context), []);
    await assert.rejects(fs.access(root), { code: "ENOENT" });
    await mock.events.get("session_shutdown")?.[0]?.({ reason: "reload" }, context.ctx);
  });
});
