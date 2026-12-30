import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "vitest";
import { isBoundedProviderId } from "../src/provider-id.js";
import {
  createUsageSettingsRuntime,
  DEFAULT_USAGE_SETTINGS,
  loadUsageSettings,
  normalizeUsageSettings,
} from "../src/settings.js";

const temporaryDirectories: string[] = [];

async function tempSettingsPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "pi-usage-settings-test-"));
  temporaryDirectories.push(directory);
  return join(directory, "pi-usage.json");
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test("normalizes owned settings and ignores the retired xAI field", () => {
  assert.deepEqual(normalizeUsageSettings({}), DEFAULT_USAGE_SETTINGS);
  assert.deepEqual(normalizeUsageSettings({ codexFastMode: true }), {
    anthropicExtraUsage: false,
    claudePlanLimits: true,
    claudeStatusPercentage: "remaining",
    claudeStatusResetCountdown: true,
    openaiUseCodexUsage: false,
    codexFastMode: true,
    codexStatusResetCountdown: true,
    codexStatusPercentage: "remaining",
    selectedTargets: {},
    statuslineDisplay: DEFAULT_USAGE_SETTINGS.statuslineDisplay,
  });
  assert.deepEqual(normalizeUsageSettings({ fireworksAccountId: "acme-prod" }), {
    anthropicExtraUsage: false,
    claudePlanLimits: true,
    claudeStatusPercentage: "remaining",
    claudeStatusResetCountdown: true,
    openaiUseCodexUsage: false,
    codexFastMode: false,
    codexStatusResetCountdown: true,
    codexStatusPercentage: "remaining",
    selectedTargets: { fireworks: "acme-prod" },
    statuslineDisplay: DEFAULT_USAGE_SETTINGS.statuslineDisplay,
  });
  assert.deepEqual(
    normalizeUsageSettings({
      fireworksAccountId: "legacy",
      selectedTargets: { fireworks: "current", custom: "project-1" },
    }),
    {
      anthropicExtraUsage: false,
      claudePlanLimits: true,
      claudeStatusPercentage: "remaining",
      claudeStatusResetCountdown: true,
      openaiUseCodexUsage: false,
      codexFastMode: false,
      codexStatusResetCountdown: true,
      codexStatusPercentage: "remaining",
      selectedTargets: { fireworks: "current", custom: "project-1" },
      statuslineDisplay: DEFAULT_USAGE_SETTINGS.statuslineDisplay,
    },
  );
  assert.deepEqual(normalizeUsageSettings({ xaiUsage: false }), DEFAULT_USAGE_SETTINGS);
  assert.deepEqual(normalizeUsageSettings({ xaiUsage: "retired" }), DEFAULT_USAGE_SETTINGS);
  assert.equal(normalizeUsageSettings({ codexFastMode: "true" }), undefined);
  assert.equal(normalizeUsageSettings({ fireworksAccountId: "../other" }), undefined);
  assert.equal(normalizeUsageSettings({ fireworksAccountId: "" }), undefined);
  assert.equal(normalizeUsageSettings({ selectedTargets: [] }), undefined);
  assert.equal(normalizeUsageSettings({ selectedTargets: { provider: "" } }), undefined);
  assert.equal(normalizeUsageSettings({ selectedTargets: { provider: "x".repeat(257) } }), undefined);
  assert.equal(normalizeUsageSettings([]), undefined);
});

test("provider IDs allow colons within the existing character and length bounds", () => {
  assert.equal(isBoundedProviderId("team:fireworks"), true);
  assert.equal(isBoundedProviderId(`A0._~:-${"x".repeat(121)}`), true);
  for (const invalid of [
    "",
    ":team",
    "team/fireworks",
    "team: fireworks",
    "team:fireworks\n",
    "__proto__",
    `team:${"x".repeat(124)}`,
    undefined,
    null,
    123,
    Symbol("team:fireworks"),
    { toString: () => "team:fireworks" },
  ]) {
    assert.equal(isBoundedProviderId(invalid), false);
  }
});

test("missing loads are side-effect free and valid loads preserve unknown fields", async () => {
  const path = await tempSettingsPath();
  const missing = await loadUsageSettings(path);
  assert.equal(missing.kind, "missing");
  assert.equal((await readdir(join(path, ".."))).length, 0);

  await writeFile(path, '{"codexFastMode":true,"fireworksAccountId":"acme","xaiUsage":false,"future":"kept"}\n');
  const loaded = await loadUsageSettings(path);
  assert.equal(loaded.kind, "loaded");
  assert.equal(loaded.settings.codexFastMode, true);
  assert.equal(loaded.settings.selectedTargets.fireworks, "acme");
  assert.equal(loaded.document?.xaiUsage, false);
  assert.equal(loaded.document?.future, "kept");
});

test("malformed, invalid, oversized, and symbolic-link settings stay read-only", async () => {
  const malformedPath = await tempSettingsPath();
  await writeFile(malformedPath, "{invalid");
  const malformed = await loadUsageSettings(malformedPath);
  assert.equal(malformed.kind, "invalid");
  const runtime = createUsageSettingsRuntime(malformedPath);
  await runtime.reload();
  await assert.rejects(runtime.update({ codexFastMode: true }), /Cannot overwrite an invalid/);
  assert.equal(await readFile(malformedPath, "utf8"), "{invalid");

  const invalidPath = await tempSettingsPath();
  await writeFile(invalidPath, '{"codexFastMode":"yes"}\n');
  assert.equal((await loadUsageSettings(invalidPath)).kind, "invalid");

  const oversizedPath = await tempSettingsPath();
  await writeFile(oversizedPath, JSON.stringify({ padding: "x".repeat(70 * 1024) }));
  assert.match((await loadUsageSettings(oversizedPath)).issue ?? "", /64 KiB/);

  const target = await tempSettingsPath();
  const link = await tempSettingsPath();
  await writeFile(target, "{}");
  await symlink(target, link);
  assert.match((await loadUsageSettings(link)).issue ?? "", /symbolic links/);
});

test("the first explicit save creates a private file and preserves unknown fields", async () => {
  const path = await tempSettingsPath();
  const runtime = createUsageSettingsRuntime(path);
  await runtime.update({ codexFastMode: true });
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    codexFastMode: true,
  });
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);

  await writeFile(path, '{"codexFastMode":true,"xaiUsage":false,"future":"kept"}\n');
  if (process.platform !== "win32") await chmod(path, 0o644);
  await runtime.update({ codexFastMode: false });
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    codexFastMode: false,
    xaiUsage: false,
    future: "kept",
  });
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("an explicit Fireworks selection atomically migrates the legacy field", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, '{"fireworksAccountId":"acme","future":"kept"}\n');
  const runtime = createUsageSettingsRuntime(path);
  await runtime.reload();
  assert.equal(runtime.get().settings.selectedTargets.fireworks, "acme");
  assert.equal(JSON.parse(await readFile(path, "utf8")).fireworksAccountId, "acme");

  await runtime.updateSelectedTarget("fireworks", "beta");
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    selectedTargets: { fireworks: "beta" },
    future: "kept",
  });
  assert.equal(runtime.get().settings.selectedTargets.fireworks, "beta");
});

test("target saves preserve unknown fields and legacy Fireworks data for other providers", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, '{"fireworksAccountId":"acme","selectedTargets":{"other":"old"},"future":"kept"}\n');
  const runtime = createUsageSettingsRuntime(path);
  await runtime.reload();
  await runtime.updateSelectedTarget("other", "new");
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    fireworksAccountId: "acme",
    selectedTargets: { other: "new" },
    future: "kept",
  });
});

test("a colon-named alias target persists independently of the built-in target", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, '{"selectedTargets":{"fireworks":"acme"}}\n');
  const runtime = createUsageSettingsRuntime(path);
  const selectedTargets = { fireworks: "acme", "team:fireworks": "team-one" };

  const saved = await runtime.updateSelectedTarget("team:fireworks", "team-one");
  assert.deepEqual(saved.settings.selectedTargets, selectedTargets);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { selectedTargets });

  const reloaded = await createUsageSettingsRuntime(path).reload();
  assert.equal(reloaded.kind, "loaded");
  assert.deepEqual(reloaded.settings.selectedTargets, selectedTargets);
});

test("failed post-publication target checks restore the exact prior settings state", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, '{"fireworksAccountId":"acme","future":"kept"}\n');
  const runtime = createUsageSettingsRuntime(path);
  await runtime.reload();
  let observedPublishedDocument: unknown;

  await assert.rejects(
    runtime.updateSelectedTarget("fireworks", "beta", undefined, async () => {
      observedPublishedDocument = JSON.parse(await readFile(path, "utf8"));
      throw new Error("credential rotated");
    }),
    /credential rotated/,
  );

  assert.deepEqual(observedPublishedDocument, {
    selectedTargets: { fireworks: "beta" },
    future: "kept",
  });
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    fireworksAccountId: "acme",
    future: "kept",
  });
  assert.equal(runtime.get().settings.selectedTargets.fireworks, "acme");
  assert.deepEqual(
    (await readdir(join(path, ".."))).filter((name) => name.endsWith(".tmp")),
    [],
  );

  const missingPath = await tempSettingsPath();
  const missingRuntime = createUsageSettingsRuntime(missingPath);
  await assert.rejects(
    missingRuntime.updateSelectedTarget("fireworks", "beta", undefined, async () => {
      assert.equal((await loadUsageSettings(missingPath)).settings.selectedTargets.fireworks, "beta");
      throw new Error("membership changed");
    }),
    /membership changed/,
  );
  assert.equal((await loadUsageSettings(missingPath)).kind, "missing");
  assert.equal(missingRuntime.get().kind, "missing");
});

test("serialized updates reread the latest document and leave no temporary files", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, '{"codexFastMode":false,"external":"first"}\n');
  const runtime = createUsageSettingsRuntime(path);
  await runtime.reload();
  await writeFile(path, '{"codexFastMode":false,"external":"newer"}\n');
  await Promise.all([runtime.update({ codexFastMode: true }), runtime.update({ codexFastMode: false })]);
  await runtime.flush();
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    codexFastMode: false,
    external: "newer",
  });
  assert.deepEqual(
    (await readdir(join(path, ".."))).filter((name) => name.endsWith(".tmp")),
    [],
  );
});

test("reload waits for queued writes and observes the latest durable Codex value", async () => {
  const path = await tempSettingsPath();
  const runtime = createUsageSettingsRuntime(path);
  const update = runtime.update({ codexFastMode: true });
  const reload = runtime.reload();
  await update;
  const reloaded = await reload;
  assert.equal(reloaded.settings.codexFastMode, true);
  assert.equal(JSON.parse(await readFile(path, "utf8")).codexFastMode, true);
});

test("aborted saves retain prior runtime state", async () => {
  const abortedPath = await tempSettingsPath();
  const abortedRuntime = createUsageSettingsRuntime(abortedPath);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(abortedRuntime.update({ codexFastMode: true }, controller.signal), /aborted/i);
  assert.equal(abortedRuntime.get().settings.codexFastMode, false);
  assert.equal((await loadUsageSettings(abortedPath)).kind, "missing");
});

test("failed saves retain prior runtime state, clean up, and do not poison retries", async () => {
  const path = await tempSettingsPath();
  let rejectRename = true;
  const runtime = createUsageSettingsRuntime({
    path,
    operations: {
      rename: async (source, destination) => {
        if (rejectRename) throw new Error("rename rejected");
        await rename(source, destination);
      },
    },
  });
  await assert.rejects(runtime.update({ codexFastMode: true }), /rename rejected/);
  assert.equal(runtime.get().settings.codexFastMode, false);
  assert.equal((await loadUsageSettings(path)).kind, "missing");
  assert.deepEqual(
    (await readdir(join(path, ".."))).filter((name) => name.endsWith(".tmp")),
    [],
  );

  rejectRename = false;
  await runtime.update({ codexFastMode: true });
  assert.equal(runtime.get().settings.codexFastMode, true);
});

test("failed explicit target migration keeps legacy data and allows a retry", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, '{"fireworksAccountId":"acme","future":"kept"}\n');
  let rejectRename = true;
  const runtime = createUsageSettingsRuntime({
    path,
    operations: {
      rename: async (source, destination) => {
        if (rejectRename) throw new Error("rename rejected");
        await rename(source, destination);
      },
    },
  });
  await runtime.reload();
  await assert.rejects(runtime.updateSelectedTarget("fireworks", "beta"), /rename rejected/);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    fireworksAccountId: "acme",
    future: "kept",
  });
  assert.equal(runtime.get().settings.selectedTargets.fireworks, "acme");

  rejectRename = false;
  await runtime.updateSelectedTarget("fireworks", "beta");
  assert.equal(runtime.get().settings.selectedTargets.fireworks, "beta");
});

test("normalizes the Codex reset countdown status preference", () => {
  assert.deepEqual(normalizeUsageSettings({ codexStatusResetCountdown: false }), {
    anthropicExtraUsage: false,
    claudePlanLimits: true,
    claudeStatusPercentage: "remaining",
    claudeStatusResetCountdown: true,
    openaiUseCodexUsage: false,
    codexFastMode: false,
    codexStatusResetCountdown: false,
    codexStatusPercentage: "remaining",
    selectedTargets: {},
    statuslineDisplay: DEFAULT_USAGE_SETTINGS.statuslineDisplay,
  });
  assert.equal(normalizeUsageSettings({ codexStatusResetCountdown: "false" }), undefined);
});

test("normalizes the Codex status percentage preference", () => {
  assert.deepEqual(normalizeUsageSettings({ codexStatusPercentage: "used" }), {
    anthropicExtraUsage: false,
    claudePlanLimits: true,
    claudeStatusPercentage: "remaining",
    claudeStatusResetCountdown: true,
    openaiUseCodexUsage: false,
    codexFastMode: false,
    codexStatusResetCountdown: true,
    codexStatusPercentage: "used",
    selectedTargets: {},
    statuslineDisplay: DEFAULT_USAGE_SETTINGS.statuslineDisplay,
  });
  assert.equal(normalizeUsageSettings({ codexStatusPercentage: "remaining" })?.codexStatusPercentage, "remaining");
  assert.equal(normalizeUsageSettings({ codexStatusPercentage: "consumed" }), undefined);
  assert.equal(normalizeUsageSettings({ codexStatusPercentage: true }), undefined);
});

test("persists the Codex status percentage preference without replacing unknown fields", async () => {
  const path = await tempSettingsPath();
  await writeFile(path, '{"future":"kept"}\n');
  const runtime = createUsageSettingsRuntime(path);
  await runtime.reload();

  await runtime.update({ codexStatusPercentage: "used" });

  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    future: "kept",
    codexStatusPercentage: "used",
  });
  assert.equal((await runtime.reload()).settings.codexStatusPercentage, "used");
});

test("normalizes and persists the Claude status percentage separately from Codex", async () => {
  const path = await tempSettingsPath();
  const runtime = createUsageSettingsRuntime(path);
  await runtime.reload();

  await runtime.update({ claudeStatusPercentage: "used" });

  const { settings } = await runtime.reload();
  assert.equal(settings.claudeStatusPercentage, "used");
  assert.equal(settings.codexStatusPercentage, "remaining");
  assert.equal(normalizeUsageSettings({ claudeStatusPercentage: "consumed" }), undefined);
});

test.each([
  { document: {}, expected: true },
  { document: { anthropicExtraUsage: true }, expected: true },
  { document: { anthropicExtraUsage: false }, expected: false },
  { document: { anthropicExtraUsage: false, claudePlanLimits: true }, expected: true },
  { document: { anthropicExtraUsage: true, claudePlanLimits: false }, expected: false },
])("Claude plan limits resolve to $expected for $document", ({ document, expected }) => {
  assert.equal(normalizeUsageSettings(document)?.claudePlanLimits, expected);
});

test("changing extra usage keeps a plan-limits choice saved by another process", async () => {
  const path = await tempSettingsPath();
  const first = createUsageSettingsRuntime(path);
  const second = createUsageSettingsRuntime(path);
  await first.reload();
  await second.reload();

  await second.update({ claudePlanLimits: false });
  await first.update({ anthropicExtraUsage: true });
  assert.equal(first.get().settings.claudePlanLimits, false);
  await first.update({ anthropicExtraUsage: false });
  assert.equal((await second.reload()).settings.claudePlanLimits, false);
});

test("Claude plan limits default On only after valid settings load", async () => {
  const path = await tempSettingsPath();
  const runtime = createUsageSettingsRuntime(path);
  assert.equal(runtime.get().settings.claudePlanLimits, false);
  assert.equal((await runtime.reload()).settings.claudePlanLimits, true);

  await runtime.update({ claudePlanLimits: false });
  assert.equal((await runtime.reload()).settings.claudePlanLimits, false);

  await writeFile(path, '{"claudePlanLimits":false,"codexFastMode":"invalid"}');
  const invalid = await runtime.reload();
  assert.equal(invalid.kind, "invalid");
  assert.equal(invalid.settings.claudePlanLimits, false);
  assert.equal(normalizeUsageSettings({ claudePlanLimits: "false" }), undefined);
});

test("normalizes and persists the Claude reset countdown separately from Codex", async () => {
  const path = await tempSettingsPath();
  const runtime = createUsageSettingsRuntime(path);
  await runtime.reload();

  await runtime.update({ claudeStatusResetCountdown: false });

  const { settings } = await runtime.reload();
  assert.equal(settings.claudeStatusResetCountdown, false);
  assert.equal(settings.codexStatusResetCountdown, true);
  assert.equal(normalizeUsageSettings({ claudeStatusResetCountdown: "false" }), undefined);
});
