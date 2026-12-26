import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "vitest";
import {
  allowsNativeRecovery,
  createCodexCompactSettingsRuntime,
  DEFAULT_CODEX_COMPACT_SETTINGS,
  loadCodexCompactSettings,
  normalizeCodexCompactSettings,
} from "../src/settings.js";

const temporaryDirectories: string[] = [];

async function tempSettingsPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "pi-codex-compact-test-"));
  temporaryDirectories.push(directory);
  return join(directory, "pi-codex-compact.json");
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test("normalizes defaults and bounded user settings", () => {
  assert.deepEqual(normalizeCodexCompactSettings({}), DEFAULT_CODEX_COMPACT_SETTINGS);
  assert.deepEqual(
    normalizeCodexCompactSettings({
      enabled: false,
      protocol: "responses-compact",
      apiProfiles: { "custom-responses": "codex-responses-v1" },
      maxRetries: 0,
    }),
    {
      ...DEFAULT_CODEX_COMPACT_SETTINGS,
      enabled: false,
      protocol: "responses-compact",
      apiProfiles: { "custom-responses": "codex-responses-v1" },
      maxRetries: 0,
    },
  );
  assert.equal(normalizeCodexCompactSettings({ protocol: "unknown" }), undefined);
  assert.equal(
    normalizeCodexCompactSettings({ apiProfiles: { "openai-codex-responses": "codex-responses-v1" } }),
    undefined,
  );
  assert.equal(
    normalizeCodexCompactSettings({ apiProfiles: { "anthropic-messages": "codex-responses-v1" } }),
    undefined,
  );
  assert.equal(normalizeCodexCompactSettings({ apiProfiles: { "custom-responses": "unknown" } }), undefined);
  assert.equal(normalizeCodexCompactSettings({ apiProfiles: { "custom responses": "codex-responses-v1" } }), undefined);
  assert.equal(normalizeCodexCompactSettings({ apiProfiles: [] }), undefined);
  assert.equal(normalizeCodexCompactSettings({ maxRetries: 3 }), undefined);
  assert.equal(normalizeCodexCompactSettings({ requestTimeoutMs: 10 }), undefined);
  assert.equal(normalizeCodexCompactSettings({ replacementTokenBudget: 1_000_000 }), undefined);
});

test("loads missing and valid files without consulting real user settings", async () => {
  const path = await tempSettingsPath();
  assert.equal((await loadCodexCompactSettings(path)).kind, "missing");
  await writeFile(path, '{"enabled":false,"futureField":"kept"}\n');
  const loaded = await loadCodexCompactSettings(path);
  assert.equal(loaded.kind, "loaded");
  assert.equal(loaded.settings.enabled, false);
  assert.equal(loaded.document?.futureField, "kept");
});

test("async compaction requires an explicit opt-in, independent of the threshold and root restriction", () => {
  assert.equal(DEFAULT_CODEX_COMPACT_SETTINGS.asyncCompaction, false);
  assert.equal(DEFAULT_CODEX_COMPACT_SETTINGS.modelAsyncCompactThresholdPercent, 65);
  assert.equal(DEFAULT_CODEX_COMPACT_SETTINGS.asyncCompactionRootOnly, false);
  for (const modelAsyncCompactThresholdPercent of [1, 65, 100]) {
    assert.deepEqual(normalizeCodexCompactSettings({ modelAsyncCompactThresholdPercent }), {
      ...DEFAULT_CODEX_COMPACT_SETTINGS,
      modelAsyncCompactThresholdPercent,
    });
  }
  assert.equal(normalizeCodexCompactSettings({ asyncCompactionRootOnly: true })?.asyncCompaction, false);
  assert.equal(normalizeCodexCompactSettings(Object.create({ asyncCompaction: true }))?.asyncCompaction, false);
  for (const field of ["asyncCompaction", "asyncCompactionRootOnly"]) {
    for (const value of [null, 0, 1, "true", {}, []]) {
      assert.equal(normalizeCodexCompactSettings({ [field]: value }), undefined);
    }
  }
  for (const asyncCompaction of [false, true]) {
    for (const modelAsyncCompactThresholdPercent of [0, 101, 65.5, "65", true, null, {}, []]) {
      assert.equal(normalizeCodexCompactSettings({ asyncCompaction, modelAsyncCompactThresholdPercent }), undefined);
    }
  }
});

test("async settings persist independently across reloads and invalid files never enable them", async () => {
  const path = await tempSettingsPath();
  const runtime = createCodexCompactSettingsRuntime(path);
  assert.deepEqual((await runtime.reload()).settings, DEFAULT_CODEX_COMPACT_SETTINGS);
  const legacy = { protocol: "auto", future: { keep: true } };
  await writeFile(path, JSON.stringify(legacy));
  assert.deepEqual((await runtime.reload()).settings, DEFAULT_CODEX_COMPACT_SETTINGS);
  await runtime.update({ modelAsyncCompactThresholdPercent: 73 });
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { ...legacy, modelAsyncCompactThresholdPercent: 73 });
  assert.equal((await runtime.reload()).settings.asyncCompaction, false);
  await runtime.update({ asyncCompactionRootOnly: true });
  await runtime.update({ asyncCompaction: true });
  const fields = { asyncCompaction: true, modelAsyncCompactThresholdPercent: 73, asyncCompactionRootOnly: true };
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { ...legacy, ...fields });
  assert.deepEqual((await runtime.reload()).settings, { ...DEFAULT_CODEX_COMPACT_SETTINGS, ...fields });
  await runtime.update({ asyncCompaction: false, asyncCompactionRootOnly: false });
  await assert.rejects(runtime.update({ asyncCompaction: true, modelAsyncCompactThresholdPercent: 0 }), /invalid/);
  assert.deepEqual((await runtime.reload()).settings, {
    ...DEFAULT_CODEX_COMPACT_SETTINGS,
    modelAsyncCompactThresholdPercent: 73,
  });
  await writeFile(path, '{"asyncCompaction":true,"modelAsyncCompactThresholdPercent":101}');
  const invalid = await runtime.reload();
  assert.equal(invalid.kind, "invalid");
  assert.equal(invalid.settings.asyncCompaction, false);
});

test("rejects invalid, oversized, and symbolic-link settings without overwriting", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, "{invalid");
  assert.equal((await loadCodexCompactSettings(path)).kind, "invalid");
  const runtime = createCodexCompactSettingsRuntime(path);
  await runtime.reload();
  await assert.rejects(runtime.update({ enabled: false }), /Cannot overwrite an invalid/);
  assert.equal(await readFile(path, "utf8"), "{invalid");

  const oversized = await tempSettingsPath();
  await writeFile(oversized, JSON.stringify({ padding: "x".repeat(70 * 1024) }));
  assert.match((await loadCodexCompactSettings(oversized)).issue ?? "", /64 KiB/);

  const target = await tempSettingsPath();
  const link = await tempSettingsPath();
  await writeFile(target, "{}");
  await symlink(target, link);
  assert.match((await loadCodexCompactSettings(link)).issue ?? "", /symbolic links/);
});

test("first explicit save creates a private settings file", async () => {
  const path = await tempSettingsPath();
  const runtime = createCodexCompactSettingsRuntime(path);
  await runtime.update({ enabled: false });
  assert.equal(JSON.parse(await readFile(path, "utf8")).enabled, false);
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("serialized updates reread latest content, preserve unknown fields, and publish atomically", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, '{"enabled":true,"external":"first"}\n');
  const runtime = createCodexCompactSettingsRuntime(path);
  await runtime.reload();
  await writeFile(path, '{"enabled":true,"external":"newer"}\n');
  await Promise.all([
    runtime.update({ enabled: false }),
    runtime.update({ maxRetries: 0 }),
    runtime.update({ protocol: "context-management" }),
  ]);
  await runtime.flush();
  const document = JSON.parse(await readFile(path, "utf8"));
  assert.equal(document.enabled, false);
  assert.equal(document.maxRetries, 0);
  assert.equal(document.external, "newer");
  assert.equal(document.protocol, "context-management");
  assert.equal((await runtime.reload()).settings.protocol, "context-management");
  assert.deepEqual(
    (await readdir(join(path, ".."))).filter((name) => name.endsWith(".tmp")),
    [],
  );
});

test("aborted settings operations do not publish", async () => {
  const path = await tempSettingsPath();
  const runtime = createCodexCompactSettingsRuntime(path);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(runtime.update({ enabled: false }, controller.signal), /aborted/i);
  assert.equal((await loadCodexCompactSettings(path)).kind, "missing");
});

test("native recovery requires a valid, explicit and effective Summarize policy", async () => {
  const path = await tempSettingsPath();
  const runtime = createCodexCompactSettingsRuntime(path);
  assert.equal(allowsNativeRecovery(await runtime.reload()), false);
  assert.equal(allowsNativeRecovery(await runtime.update({ maxRetries: 0 })), false);

  const allowed = await runtime.update({ checkpointRecovery: "summarize" });
  assert.equal(allowsNativeRecovery(allowed), true);
  assert.equal(allowsNativeRecovery({ ...allowed, kind: "invalid" }), false);
  const inherited = Object.create({ checkpointRecovery: "summarize" });
  assert.equal(allowsNativeRecovery({ ...allowed, document: inherited }), false);
  const cancelled = { ...allowed.settings, checkpointRecovery: "cancel" as const };
  assert.equal(allowsNativeRecovery({ ...allowed, settings: cancelled }), false);
  assert.equal(allowsNativeRecovery(await runtime.update({ enabled: false })), false);
  assert.equal(allowsNativeRecovery(await runtime.update({ enabled: true, checkpointRecovery: "cancel" })), false);

  for (const contents of ["{}", '{"checkpointRecovery":"summarize","maxRetries":3}']) {
    await writeFile(path, contents);
    const state = await runtime.reload();
    assert.equal(state.settings.checkpointRecovery, "summarize");
    assert.equal(allowsNativeRecovery(state), false);
  }
});

test("checkpoint recovery defaults, validation, queued persistence and failed writes", async () => {
  assert.equal(normalizeCodexCompactSettings({})?.checkpointRecovery, "summarize");
  for (const value of ["cancel", "summarize"] as const)
    assert.equal(normalizeCodexCompactSettings({ checkpointRecovery: value })?.checkpointRecovery, value);
  for (const value of [null, false, 0, "native", {}, []])
    assert.equal(normalizeCodexCompactSettings({ checkpointRecovery: value }), undefined);
  const path = await tempSettingsPath();
  await writeFile(path, '{"future":{"keep":true}}');
  const runtime = createCodexCompactSettingsRuntime(path);
  await runtime.reload();
  await Promise.all([
    runtime.update({ checkpointRecovery: "cancel" }),
    runtime.update({ checkpointRecovery: "summarize" }),
  ]);
  await runtime.flush();
  assert.equal((await runtime.reload()).settings.checkpointRecovery, "summarize");
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")).future, { keep: true });
  await assert.rejects(runtime.update({ checkpointRecovery: "invalid" as "cancel" }));
  assert.equal(runtime.get().settings.checkpointRecovery, "summarize");
  await runtime.update({ checkpointRecovery: "cancel" });
  assert.equal((await runtime.reload()).settings.checkpointRecovery, "cancel");
  await writeFile(path, '{"checkpointRecovery":"unknown"}');
  await runtime.reload();
  await assert.rejects(runtime.update({ checkpointRecovery: "cancel" }), /Cannot overwrite/);
  assert.equal(await readFile(path, "utf8"), '{"checkpointRecovery":"unknown"}');
});
