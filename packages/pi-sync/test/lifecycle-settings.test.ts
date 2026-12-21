import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { test } from "vitest";
import {
  configFromSettings,
  loadPartialConfig,
  loadSettingsConfig,
  syncCheckConfigFingerprint,
  syncConfigReviewFingerprint,
} from "../src/engine/settings/config.js";
import { localConfigPath, withConfigPublicationReadyHookForTest } from "../src/engine/settings/config-file.js";
import { lifecycleActions } from "../src/engine/settings/lifecycle.js";
import {
  addSyncSetup,
  SyncSetupReviewChangedError,
  saveNewV3Settings,
  updateSyncSetup,
} from "../src/engine/settings/settings-management.js";
import { requireSettings, updateLocalConfig } from "../src/engine/settings/settings-store.js";
import type { SyncSetupSettings } from "../src/engine/settings/settings-types.js";
import { validateSettingsDocument } from "../src/engine/settings/settings-validation.js";
import { v3S3Settings, withTempHome } from "./helpers.js";

const off = { onStartup: "off", onShutdown: "off" } as const;
const legacyVersions = [3, 4, 5, 6, 7, 8, 9];

function settings(sync: Record<string, unknown>, version = 10) {
  const document = v3S3Settings();
  const storage = document.syncSetups.home.storage;
  return validateSettingsDocument({ ...document, version, syncSetups: { home: { storage, sync } } });
}

test.each([...legacyVersions, 10])(
  "version %i retains all legacy flag combinations and session selection",
  (version) => {
    for (const [automatic, automaticTransfer, onStartup] of [
      [false, false, "off"],
      [true, false, "check"],
      [false, true, "sync"],
      [true, true, "sync"],
    ] as const) {
      for (const selected of [false, true]) {
        const include = selected ? ["sessions"] : ["settings.json"];
        const document = settings({ include, automatic, automaticTransfer }, version);
        const expected = { onStartup, onShutdown: automatic && selected ? "push" : "off", legacy: true };
        assert.deepEqual(lifecycleActions(document.syncSetups.home.sync), expected);
        assert.deepEqual(lifecycleActions(configFromSettings(document)), expected);
      }
    }
  },
);

test.each([
  [{ include: ["sessions"], exclude: ["sessions/**"] }, "off"],
  [{ scope: "agent-directory", sessions: false }, "off"],
  [{ scope: "agent-directory", sessions: true }, "push"],
  [{ scope: "agent-directory", sessions: true, exclude: ["sessions/"] }, "off"],
  [{ scope: "agent-directory", sessions: true, exclude: ["sessions/"], reinclude: ["sessions/kept"] }, "push"],
] as const)("legacy shutdown honors the effective selection %j", (selection, expected) => {
  const document = settings({ ...selection, automatic: true });
  assert.equal(lifecycleActions(document.syncSetups.home.sync).onShutdown, expected);
  assert.equal(lifecycleActions(configFromSettings(document)).onShutdown, expected);
});

test("legacy settings keep the pre-upgrade review and check fingerprints", () => {
  const settings = v3S3Settings({ automatic: true, include: ["settings.json", "sessions"] });
  for (const version of [...legacyVersions, 10]) {
    const config = configFromSettings(validateSettingsDocument({ ...settings, version }));
    assert.equal(config.automaticTransfer, false);
    assert.equal(
      syncConfigReviewFingerprint(config),
      "14541763f3c8b95a567e5e3193e9dfc27dffa42929ede6cf3470da922d0bacf0",
    );
    assert.equal(
      syncCheckConfigFingerprint(config),
      "f0a8da81aaffd0368c69d6eb7876e315ca9a70bef895eb8c28ad37fc848ed935",
    );
  }
});

test("all twelve action pairs are independent of sessions and distinct from legacy authorization", () => {
  for (const include of [["settings.json"], ["sessions"]]) {
    const legacy = configFromSettings(settings({ include, automatic: true }));
    const checks = new Set([syncCheckConfigFingerprint(legacy)]);
    const reviews = new Set([syncConfigReviewFingerprint(legacy)]);
    for (const onStartup of ["off", "check", "pull", "sync"]) {
      for (const onShutdown of ["off", "push", "sync"]) {
        const document = settings({ include, onStartup, onShutdown });
        const config = configFromSettings(document);
        const expected = { onStartup, onShutdown, legacy: false };
        assert.deepEqual(lifecycleActions(document.syncSetups.home.sync), expected);
        assert.deepEqual(lifecycleActions(config), expected);
        assert.deepEqual(config.include, include);
        assert.equal(Object.hasOwn(config, "automatic"), false);
        assert.equal(Object.hasOwn(config, "automaticTransfer"), false);
        checks.add(syncCheckConfigFingerprint(config));
        reviews.add(syncConfigReviewFingerprint(config));
      }
    }
    assert.equal(checks.size, 13);
    assert.equal(reviews.size, 13);
  }
});

test.each(legacyVersions)("version %i refuses lifecycle fields even if both actions are off", (version) => {
  assert.throws(() => settings({ include: [], ...off }, version), /settings version 10/u);
});

test.each([
  {},
  { automaticTransfer: true },
  { onStartup: "off" },
  { onShutdown: "off" },
  { ...off, onStartup: "push" },
  { ...off, onShutdown: "pull" },
  { ...off, onShutdown: "check" },
  { ...off, onStartup: true },
  { ...off, onShutdown: null },
  { ...off, automatic: false },
  { ...off, automaticTransfer: false },
])("version 10 refuses incomplete, invalid or mixed lifecycle fields %j", (actions) => {
  assert.throws(() => settings({ include: [], ...actions }), /Invalid pi-sync settings/u);
});

test("creating a setup with explicit actions selects version 10; transfer limits never lower it", () =>
  withTempHome(async () => {
    const document = settings({ include: ["settings.json"], ...off });
    const saved = await saveNewV3Settings({
      setupName: "home",
      connectionName: "r2",
      connection: document.storageConnections.r2,
      setup: document.syncSetups.home,
    });
    assert.equal(saved.version, 10);
    assert.deepEqual(saved.syncSetups, document.syncSetups);
    const partial = await loadPartialConfig();
    assert.deepEqual(lifecycleActions(partial), { ...off, legacy: false });
    assert.equal(Object.hasOwn(partial, "automatic"), false);
    await updateSyncSetup("home", (setup) => ({ ...setup, sync: { ...setup.sync, maxFileSizeMiB: 2 } }));
    const config = await loadSettingsConfig();
    assert.equal(config.settingsVersion, 10);
    assert.equal(config.maxFileSizeMiB, 2);
  }));

test("adding an explicit setup preserves the legacy setup, even after later size edits", () =>
  withTempHome(async () => {
    const document = settings({ include: ["settings.json"], automatic: true, future: true }, 3);
    await updateLocalConfig(() => document);
    const legacy = await loadSettingsConfig();
    const work: SyncSetupSettings = {
      storage: { ...document.syncSetups.home.storage, path: "work" },
      sync: { scope: "agent-directory", ...off },
    };
    await addSyncSetup("work", work);
    assert.deepEqual(await requireSettings(), {
      ...document,
      version: 10,
      syncSetups: { ...document.syncSetups, work },
    });
    assert.equal(syncCheckConfigFingerprint(await loadSettingsConfig()), syncCheckConfigFingerprint(legacy));
    await updateSyncSetup("home", (setup) => ({ ...setup, sync: { ...setup.sync, maxDirectorySizeMiB: 8 } }));
    const saved = await requireSettings();
    assert.equal(saved.version, 10);
    assert.deepEqual(saved.syncSetups.home.sync, { ...document.syncSetups.home.sync, maxDirectorySizeMiB: 8 });
    const before = await fs.readFile(localConfigPath());
    await assert.rejects(
      updateLocalConfig(() => ({ ...document, version: 9 })),
      /cannot be downgraded/u,
    );
    assert.deepEqual(await fs.readFile(localConfigPath()), before);
  }));

function convert(setup: SyncSetupSettings): SyncSetupSettings {
  const { automatic: _check, automaticTransfer: _transfer, ...sync } = setup.sync;
  return { ...setup, sync: { ...sync, onStartup: "check", onShutdown: "off" } };
}

test("a reviewed conversion preserves unrelated fields and invalidates old reviews even with the same actions", () =>
  withTempHome(async (agentDir) => {
    const document = settings(
      { include: ["settings.json"], automatic: true, automaticTransfer: false, future: true },
      3,
    );
    document.syncSetups.work = {
      ...document.syncSetups.home,
      storage: { ...document.syncSetups.home.storage, path: "work" },
    };
    const original = JSON.stringify({ ...document, future: { keep: true } });
    await fs.mkdir(agentDir, { recursive: true });
    await fs.writeFile(localConfigPath(), original, { mode: 0o600 });
    const active = await loadSettingsConfig();
    const options = { expectedActiveSetup: true, expectedConfigFingerprint: syncCheckConfigFingerprint(active) };
    await updateSyncSetup("home", (setup) => setup, options);
    assert.equal(await fs.readFile(localConfigPath(), "utf8"), original);
    await updateSyncSetup("home", convert, options);
    assert.deepEqual(await requireSettings(), {
      ...document,
      future: { keep: true },
      version: 10,
      syncSetups: { ...document.syncSetups, home: convert(document.syncSetups.home) },
    });
    await assert.rejects(updateSyncSetup("home", convert, options), SyncSetupReviewChangedError);
  }));

test.each(["cancel", "write failure"])("a conversion interrupted by %s keeps the original file", (cause) =>
  withTempHome(async () => {
    const document = settings({ include: ["sessions"], automatic: true, maxFileSizeMiB: 2 }, 9);
    await updateLocalConfig(() => document);
    const original = await fs.readFile(localConfigPath());
    const controller = new AbortController();
    await assert.rejects(
      withConfigPublicationReadyHookForTest(
        async () => {
          if (cause === "cancel") controller.abort(new Error("cancel"));
          else throw new Error("write failure");
        },
        () => updateSyncSetup("home", convert, { signal: controller.signal }),
      ),
      { message: cause },
    );
    assert.deepEqual(await fs.readFile(localConfigPath()), original);
    await updateSyncSetup("home", convert);
    assert.equal((await requireSettings()).version, 10);
  }),
);
