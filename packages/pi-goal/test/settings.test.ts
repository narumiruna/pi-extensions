import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { DEFAULT_GOAL_SETTINGS, normalizeGoalSettings, readGoalSettings, saveGoalSettings } from "../src/settings.js";

const DEFAULT_GOAL_SETTINGS_DOCUMENT = `${JSON.stringify(DEFAULT_GOAL_SETTINGS, null, 2)}\n`;

test("normalizeGoalSettings applies defaults and ignores retired tool visibility", () => {
  assert.equal("toolVisibility" in DEFAULT_GOAL_SETTINGS, false);
  assert.equal(DEFAULT_GOAL_SETTINGS.continuationLimits.automaticTurns, 25);
  assert.deepEqual(DEFAULT_GOAL_SETTINGS.rpc, { enabled: false });
  assert.equal(DEFAULT_GOAL_SETTINGS.retryUsageLimits, false);
  assert.equal(normalizeGoalSettings({})?.defaultWaitDelayMs, 300_000);
  assert.deepEqual(normalizeGoalSettings({}), DEFAULT_GOAL_SETTINGS);
  assert.deepEqual(normalizeGoalSettings({ futureOption: true }), DEFAULT_GOAL_SETTINGS);
  assert.deepEqual(normalizeGoalSettings({ toolVisibility: "always" }), DEFAULT_GOAL_SETTINGS);
  assert.deepEqual(normalizeGoalSettings({ toolVisibility: "after-first-goal" }), DEFAULT_GOAL_SETTINGS);
  assert.deepEqual(normalizeGoalSettings({ toolVisibility: "sometimes" }), DEFAULT_GOAL_SETTINGS);
  assert.deepEqual(
    normalizeGoalSettings({ experimental: { goals: true, futureOption: "kept-compatible" } }),
    DEFAULT_GOAL_SETTINGS,
  );
  assert.deepEqual(normalizeGoalSettings({ experimental: true }), DEFAULT_GOAL_SETTINGS);
  assert.deepEqual(normalizeGoalSettings({ experimental: { goals: "yes" } }), DEFAULT_GOAL_SETTINGS);
  assert.deepEqual(normalizeGoalSettings({ rpc: {} }), DEFAULT_GOAL_SETTINGS);
  assert.deepEqual(normalizeGoalSettings({ rpc: { enabled: true } }), {
    ...DEFAULT_GOAL_SETTINGS,
    rpc: { enabled: true },
  });
  assert.deepEqual(normalizeGoalSettings({ rpc: { enabled: false, future: true } }), {
    ...DEFAULT_GOAL_SETTINGS,
    rpc: { enabled: false },
  });
  assert.deepEqual(normalizeGoalSettings({ continuationLimits: {} }), DEFAULT_GOAL_SETTINGS);
  assert.deepEqual(normalizeGoalSettings({ continuationLimits: { automaticTurns: 7 } }), {
    ...DEFAULT_GOAL_SETTINGS,
    continuationLimits: { automaticTurns: 7, noProgressTurns: 3 },
  });
  assert.deepEqual(normalizeGoalSettings({ continuationLimits: { noProgressTurns: 2 } }), {
    ...DEFAULT_GOAL_SETTINGS,
    continuationLimits: { automaticTurns: 25, noProgressTurns: 2 },
  });
  assert.deepEqual(
    normalizeGoalSettings({
      continuationLimits: { automaticTurns: null, noProgressTurns: null, future: true },
    }),
    {
      ...DEFAULT_GOAL_SETTINGS,
      continuationLimits: { automaticTurns: null, noProgressTurns: null },
    },
  );

  for (const value of [
    null,
    [],
    "always",
    { rpc: true },
    { rpc: [] },
    { rpc: { enabled: "yes" } },
    { continuationLimits: true },
    { continuationLimits: [] },
    { continuationLimits: { automaticTurns: 0 } },
    { continuationLimits: { automaticTurns: -1 } },
    { continuationLimits: { automaticTurns: 1.5 } },
    { continuationLimits: { automaticTurns: Number.MAX_SAFE_INTEGER + 1 } },
    { continuationLimits: { noProgressTurns: "3" } },
  ]) {
    assert.equal(normalizeGoalSettings(value), undefined);
  }
});

test("finalReport defaults on for older documents and trims optional template paths", () => {
  assert.deepEqual(DEFAULT_GOAL_SETTINGS.finalReport, { enabled: true });
  assert.deepEqual(normalizeGoalSettings({ retryUsageLimits: true })?.finalReport, { enabled: true });
  for (const finalReport of [{}, { template: "" }, { template: " \t\n" }]) {
    assert.deepEqual(normalizeGoalSettings({ finalReport }), DEFAULT_GOAL_SETTINGS);
  }
  for (const template of ["~/report.md", "/tmp/report.md", "templates/my report.md"]) {
    assert.deepEqual(normalizeGoalSettings({ finalReport: { template: ` ${template} ` } })?.finalReport, {
      enabled: true,
      template,
    });
  }
  assert.deepEqual(normalizeGoalSettings({ finalReport: { enabled: false, template: " " } })?.finalReport, {
    enabled: false,
  });
});

test("legacy report preferences migrate only on a successful explicit save", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-goal-legacy-report-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const settingsPath = join(directory, "pi-goal.json");
  const report = { enabled: false, template: "./my report.md" };
  const document = JSON.stringify({ completionSummary: { ...report, future: 1 }, unrelated: true });
  writeFileSync(settingsPath, document);
  const loaded = readGoalSettings(settingsPath);
  assert.equal(loaded.kind, "loaded");
  assert.deepEqual(loaded.settings.finalReport, report);
  assert.equal(readFileSync(settingsPath, "utf8"), document);

  assert.throws(
    () =>
      saveGoalSettings(loaded.settings, settingsPath, {
        renameSync() {
          throw new Error("rename failed");
        },
      }),
    /rename failed/,
  );
  assert.equal(readFileSync(settingsPath, "utf8"), document);
  saveGoalSettings(loaded.settings, settingsPath);
  const saved = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.equal(Object.hasOwn(saved, "completionSummary"), false);
  assert.deepEqual(saved.finalReport, { ...report, future: 1 });
  assert.equal(saved.unrelated, true);
  assert.deepEqual(readGoalSettings(settingsPath), loaded);
});

test("finalReport takes precedence as a whole, including invalid values and template resets", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-goal-report-precedence-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const settingsPath = join(directory, "pi-goal.json");
  const completionSummary = { enabled: false, template: "old.md", future: 1 };
  const finalReport = { enabled: true, future: 2 };
  assert.equal(normalizeGoalSettings({ completionSummary: null }), undefined);
  assert.equal(normalizeGoalSettings({ completionSummary, finalReport: null }), undefined);
  assert.deepEqual(normalizeGoalSettings({ completionSummary: null, finalReport }), DEFAULT_GOAL_SETTINGS);
  assert.deepEqual(normalizeGoalSettings({ completionSummary, finalReport: {} }), DEFAULT_GOAL_SETTINGS);
  writeFileSync(settingsPath, JSON.stringify({ completionSummary, finalReport }));
  const loaded = readGoalSettings(settingsPath);
  assert.equal(loaded.kind, "loaded");
  assert.deepEqual(loaded.settings.finalReport, { enabled: true });
  saveGoalSettings(loaded.settings, settingsPath);
  const saved = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.equal(Object.hasOwn(saved, "completionSummary"), false);
  assert.deepEqual(saved.finalReport, finalReport);
});

test("invalid finalReport settings block loads and saves without overwriting the file", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-goal-settings-report-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const settingsPath = join(directory, "pi-goal.json");
  for (const finalReport of [
    null,
    true,
    [],
    { enabled: null },
    { enabled: "false" },
    { enabled: 1 },
    { template: null },
    { template: false },
    { template: [] },
    { template: {} },
  ]) {
    const document = JSON.stringify({ finalReport });
    writeFileSync(settingsPath, document);
    assert.equal(readGoalSettings(settingsPath).kind, "invalid");
    assert.throws(() => saveGoalSettings(DEFAULT_GOAL_SETTINGS, settingsPath), /invalid settings/i);
    assert.equal(readFileSync(settingsPath, "utf8"), document);
  }
});

test("retryUsageLimits accepts only booleans and defaults off for older documents", () => {
  assert.equal(normalizeGoalSettings({})?.retryUsageLimits, false);
  for (const retryUsageLimits of [false, true]) {
    assert.deepEqual(normalizeGoalSettings({ retryUsageLimits }), {
      ...DEFAULT_GOAL_SETTINGS,
      retryUsageLimits,
    });
  }
  for (const retryUsageLimits of [undefined, null, "true", "false", "On", 0, 1, [], {}]) {
    assert.equal(normalizeGoalSettings({ retryUsageLimits }), undefined);
  }
});

test("default wait deadline accepts only a whole number in range or null", () => {
  for (const defaultWaitDelayMs of [10_000, 600_000, 2_147_483_647, null]) {
    assert.equal(normalizeGoalSettings({ defaultWaitDelayMs })?.defaultWaitDelayMs, defaultWaitDelayMs);
  }
  for (const defaultWaitDelayMs of [
    undefined,
    0,
    9_999,
    10_000.5,
    2_147_483_648,
    NaN,
    Infinity,
    "600000",
    false,
    [],
    {},
  ]) {
    assert.equal(normalizeGoalSettings({ defaultWaitDelayMs }), undefined);
  }
});

test("default wait deadline round-trips without losing unknown settings", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-goal-settings-deadline-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const settingsPath = join(directory, "pi-goal.json");
  const original = '{"future":"preserve"}\n';
  writeFileSync(settingsPath, original);
  assert.deepEqual(readGoalSettings(settingsPath), { kind: "loaded", settings: DEFAULT_GOAL_SETTINGS });
  assert.equal(readFileSync(settingsPath, "utf8"), original);

  for (const defaultWaitDelayMs of [600_000, null]) {
    const settings = { ...DEFAULT_GOAL_SETTINGS, defaultWaitDelayMs };
    saveGoalSettings(settings, settingsPath);
    assert.deepEqual(readGoalSettings(settingsPath), { kind: "loaded", settings });
    assert.deepEqual(JSON.parse(readFileSync(settingsPath, "utf8")), { ...settings, future: "preserve" });
  }

  const saved = readFileSync(settingsPath, "utf8");
  assert.throws(
    () => saveGoalSettings({ ...DEFAULT_GOAL_SETTINGS, defaultWaitDelayMs: 9_999 }, settingsPath),
    /invalid pi-goal settings/i,
  );
  assert.throws(
    () =>
      saveGoalSettings(DEFAULT_GOAL_SETTINGS, settingsPath, {
        renameSync() {
          throw new Error("rename failed");
        },
      }),
    /rename failed/i,
  );
  assert.equal(readFileSync(settingsPath, "utf8"), saved);
  assert.deepEqual(readdirSync(directory), ["pi-goal.json"]);

  const invalid = '{"defaultWaitDelayMs":"600000","future":"preserve"}\n';
  writeFileSync(settingsPath, invalid);
  assert.equal(readGoalSettings(settingsPath).kind, "invalid");
  assert.throws(() => saveGoalSettings(DEFAULT_GOAL_SETTINGS, settingsPath), /invalid settings/i);
  assert.equal(readFileSync(settingsPath, "utf8"), invalid);
});

test("saveGoalSettings creates a complete document only on explicit save", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-goal-settings-create-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const parent = join(directory, "nested");
  const settingsPath = join(parent, "pi-goal.json");

  assert.deepEqual(readGoalSettings(settingsPath), { kind: "missing" });
  assert.equal(existsSync(parent), false);

  saveGoalSettings(DEFAULT_GOAL_SETTINGS, settingsPath);

  assert.equal(readFileSync(settingsPath, "utf8"), DEFAULT_GOAL_SETTINGS_DOCUMENT);
  assert.deepEqual(readdirSync(parent), ["pi-goal.json"]);
});

test("saveGoalSettings atomically preserves unknown top-level and nested fields", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-goal-settings-save-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const settingsPath = join(directory, "pi-goal.json");
  writeFileSync(
    settingsPath,
    JSON.stringify({
      future: { enabled: true },
      toolVisibility: "after-first-goal",
      experimental: { goals: true, futureQueue: "keep" },
      rpc: { enabled: true, futureRpc: "keep" },
      finalReport: { futureReport: { keep: true } },
      retryUsageLimits: false,
      continuationLimits: { automaticTurns: 25, noProgressTurns: 3, futureLimit: 9 },
    }),
  );

  saveGoalSettings(
    {
      rpc: { enabled: false },
      finalReport: { enabled: false, template: "  report.md  " },
      retryUsageLimits: true,
      defaultWaitDelayMs: 600_000,
      continuationLimits: { automaticTurns: 40, noProgressTurns: null },
    },
    settingsPath,
  );

  assert.deepEqual(JSON.parse(readFileSync(settingsPath, "utf8")), {
    future: { enabled: true },
    toolVisibility: "after-first-goal",
    experimental: { goals: true, futureQueue: "keep" },
    rpc: { enabled: false, futureRpc: "keep" },
    finalReport: { enabled: false, template: "report.md", futureReport: { keep: true } },
    retryUsageLimits: true,
    defaultWaitDelayMs: 600_000,
    continuationLimits: { automaticTurns: 40, noProgressTurns: null, futureLimit: 9 },
  });
  const loaded = readGoalSettings(settingsPath);
  assert.equal(loaded.kind, "loaded");
  assert.deepEqual(loaded.settings.finalReport, { enabled: false, template: "report.md" });
  const reset = { ...loaded.settings, finalReport: { enabled: false } };
  saveGoalSettings(reset, settingsPath);
  assert.deepEqual(readGoalSettings(settingsPath), { kind: "loaded", settings: reset });
  assert.deepEqual(JSON.parse(readFileSync(settingsPath, "utf8")).finalReport, {
    enabled: false,
    futureReport: { keep: true },
  });
  assert.deepEqual(readdirSync(directory), ["pi-goal.json"]);
});

test("saveGoalSettings refuses malformed files and cleans a failed atomic write", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-goal-settings-save-failure-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const settingsPath = join(directory, "pi-goal.json");
  writeFileSync(settingsPath, "{invalid");
  assert.throws(() => saveGoalSettings(DEFAULT_GOAL_SETTINGS, settingsPath), /invalid settings/i);
  assert.equal(readFileSync(settingsPath, "utf8"), "{invalid");

  writeFileSync(settingsPath, DEFAULT_GOAL_SETTINGS_DOCUMENT);
  assert.throws(
    () =>
      saveGoalSettings(DEFAULT_GOAL_SETTINGS, settingsPath, {
        renameSync() {
          throw new Error("rename failed");
        },
      }),
    /rename failed/,
  );
  assert.equal(readFileSync(settingsPath, "utf8"), DEFAULT_GOAL_SETTINGS_DOCUMENT);
  assert.deepEqual(readdirSync(directory), ["pi-goal.json"]);
});

test("retryUsageLimits atomic failures preserve the previous file and allow the next save", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-goal-settings-retry-failure-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const settingsPath = join(directory, "pi-goal.json");
  const previous = { ...DEFAULT_GOAL_SETTINGS, retryUsageLimits: true, future: { keep: "latest" } };
  const document = `${JSON.stringify(previous)}\n`;
  const next = { ...DEFAULT_GOAL_SETTINGS, retryUsageLimits: false };

  for (const operation of ["writeFileSync", "renameSync"] as const) {
    writeFileSync(settingsPath, document);
    assert.throws(
      () =>
        saveGoalSettings(next, settingsPath, {
          [operation]() {
            throw new Error(`${operation} failed`);
          },
        }),
      new RegExp(`${operation} failed`),
    );
    assert.equal(readFileSync(settingsPath, "utf8"), document);
    assert.deepEqual(readGoalSettings(settingsPath), {
      kind: "loaded",
      settings: { ...DEFAULT_GOAL_SETTINGS, retryUsageLimits: true },
    });
    assert.deepEqual(readdirSync(directory), ["pi-goal.json"]);
    saveGoalSettings(next, settingsPath);
    assert.deepEqual(JSON.parse(readFileSync(settingsPath, "utf8")), { ...previous, retryUsageLimits: false });
  }
});

test("invalid retryUsageLimits blocks loads and saves without replacing the document", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-goal-settings-retry-invalid-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const settingsPath = join(directory, "pi-goal.json");
  for (const value of [null, "false", 1, [], {}]) {
    const document = JSON.stringify({ retryUsageLimits: value, future: "preserve" });
    writeFileSync(settingsPath, document);
    assert.equal(readGoalSettings(settingsPath).kind, "invalid");
    assert.throws(() => saveGoalSettings(DEFAULT_GOAL_SETTINGS, settingsPath), /invalid settings/i);
    assert.equal(readFileSync(settingsPath, "utf8"), document);
    assert.deepEqual(readdirSync(directory), ["pi-goal.json"]);
  }
  writeFileSync(settingsPath, DEFAULT_GOAL_SETTINGS_DOCUMENT);
  assert.throws(
    () => saveGoalSettings({ ...DEFAULT_GOAL_SETTINGS, retryUsageLimits: "true" } as never, settingsPath),
    /invalid pi-goal settings/i,
  );
  assert.equal(readFileSync(settingsPath, "utf8"), DEFAULT_GOAL_SETTINGS_DOCUMENT);
});

test("readGoalSettings distinguishes missing, loaded, malformed, and unreadable files", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "pi-goal-settings-"));
  t.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const settingsPath = join(directory, "pi-goal.json");

  assert.deepEqual(readGoalSettings(settingsPath), { kind: "missing" });

  await writeFile(settingsPath, '{"toolVisibility":"after-first-goal","experimental":{"goals":true}}\n', "utf8");
  assert.deepEqual(readGoalSettings(settingsPath), { kind: "loaded", settings: DEFAULT_GOAL_SETTINGS });

  await writeFile(settingsPath, "{invalid", "utf8");
  const malformed = readGoalSettings(settingsPath);
  assert.equal(malformed.kind, "invalid");
  assert.match(malformed.kind === "invalid" ? malformed.reason : "", /pi-goal\.json/);

  await mkdir(join(directory, "not-a-file"));
  const unreadable = readGoalSettings(join(directory, "not-a-file"));
  assert.equal(unreadable.kind, "invalid");
  assert.match(unreadable.kind === "invalid" ? unreadable.reason : "", /not-a-file/);
});
