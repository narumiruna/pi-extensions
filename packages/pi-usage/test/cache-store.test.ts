import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import usageExtension, {
  createDiskUsageCacheStore,
  USAGE_CACHE_VERSION,
  type UsageReport,
  usageCacheDir,
} from "../src/index.js";
import { createUsageSettingsRuntime } from "../src/settings.js";

const CACHE_TTL_MS = 5 * 60 * 1000;

const GOOGLE_MODEL = {
  id: "gemini-4-neon",
  name: "Gemini Neon",
  provider: "google-ai-ultra",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
};

const QUOTA_URL = "https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota";

function makeTempDir(prefix = "pi-usage-cache-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function sampleReport(remaining = 98, capturedAt = 1_000_000): UsageReport {
  return {
    providerId: "google-ai-ultra",
    providerName: "Google AI Ultra",
    capturedAt,
    source: "google-ai-ultra-quota",
    semantics: { kind: "consumer-subscription", label: "Google AI Ultra subscription quota" },
    buckets: [
      {
        id: "quota",
        label: "Quota",
        used: 100 - remaining,
        remaining,
        limit: 100,
        unit: "percent",
        resetsAt: Math.floor((capturedAt + 9_000_000) / 1_000),
      },
    ],
    metrics: [{ id: "model-usage:gemini-4-neon", label: "gemini-4-neon", value: 100 - remaining, unit: "percent" }],
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("disk cache store lazily creates salt, enforces permissions, round-trips reports, and expires by TTL", () => {
  const dir = makeTempDir();
  try {
    const store = createDiskUsageCacheStore({ dir });
    assert.equal(store.salt(false), undefined);
    assert.deepEqual(readdirSync(dir), []);

    const salt = store.salt(true);
    assert.ok(salt instanceof Uint8Array);
    assert.equal(salt.byteLength, 32);
    assert.deepEqual(store.salt(false), salt);

    const now = 1_700_000_000_000;
    const report = sampleReport(85, now);
    store.set("google-ai-ultra", { key: "acct-a", createdAt: now, expiresAt: now + CACHE_TTL_MS, report }, now);

    // Permissions and atomic persistence (no leftover tmp files)
    const files = readdirSync(dir).sort();
    assert.deepEqual(files, [".salt", "google-ai-ultra.json"]);
    assert.equal(statSync(join(dir, ".salt")).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "google-ai-ultra.json")).mode & 0o777, 0o600);

    // Fresh read from a separate store instance succeeds
    const reopened = createDiskUsageCacheStore({ dir });
    assert.deepEqual(reopened.salt(false), salt);
    const hit = reopened.get("google-ai-ultra", "acct-a", now + 60_000);
    assert.ok(hit);
    assert.equal(hit.createdAt, now);
    assert.equal(hit.expiresAt, now + CACHE_TTL_MS);
    assert.deepEqual(hit.report, report);

    // Expired entry is not returned
    assert.equal(reopened.get("google-ai-ultra", "acct-a", now + CACHE_TTL_MS), undefined);

    // Delete single entry and provider file
    reopened.delete("google-ai-ultra", "acct-a", now + 60_000);
    assert.deepEqual(readdirSync(dir), [".salt"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("disk cache store isolates multiple accounts, bounds entry count, and rejects invalid/corrupt/symlinked files", () => {
  const dir = makeTempDir();
  try {
    const store = createDiskUsageCacheStore({ dir, maxEntriesPerProvider: 2 });
    const now = 1_700_000_000_000;
    store.set(
      "google-ai-ultra",
      { key: "k1", createdAt: now, expiresAt: now + 60_000, report: sampleReport(90, now) },
      now,
    );
    store.set(
      "google-ai-ultra",
      { key: "k2", createdAt: now + 1, expiresAt: now + 60_000, report: sampleReport(80, now + 1) },
      now + 1,
    );
    store.set(
      "google-ai-ultra",
      { key: "k3", createdAt: now + 2, expiresAt: now + 60_000, report: sampleReport(70, now + 2) },
      now + 2,
    );

    assert.equal(store.get("google-ai-ultra", "k1", now + 10), undefined);
    assert.equal(store.get("google-ai-ultra", "k2", now + 10)?.report.buckets[0]?.remaining, 80);
    assert.equal(store.get("google-ai-ultra", "k3", now + 10)?.report.buckets[0]?.remaining, 70);

    // Path traversal provider IDs are safely ignored
    store.set("../escape", { key: "k1", createdAt: now, expiresAt: now + 60_000, report: sampleReport(50, now) }, now);
    assert.equal(store.get("../escape", "k1", now + 10), undefined);

    // Corrupt JSON fails closed
    writeFileSync(join(dir, "google-ai-ultra.json"), "{not-valid-json", "utf8");
    assert.equal(store.get("google-ai-ultra", "k2", now + 10), undefined);

    // Wrong version fails closed
    writeFileSync(
      join(dir, "google-ai-ultra.json"),
      JSON.stringify({ version: USAGE_CACHE_VERSION + 1, providerId: "google-ai-ultra", entries: [] }),
      "utf8",
    );
    assert.equal(store.get("google-ai-ultra", "k2", now + 10), undefined);

    // Symlinked cache file is never read, followed, or replaced on write
    const outsideDir = makeTempDir("pi-usage-outside-");
    const outsideTarget = join(outsideDir, "target.json");
    const outsideContent = JSON.stringify({
      version: USAGE_CACHE_VERSION,
      providerId: "deepseek",
      entries: [{ key: "k", createdAt: now, expiresAt: now + 60_000, report: sampleReport(50, now) }],
    });
    try {
      writeFileSync(outsideTarget, outsideContent, { encoding: "utf8", mode: 0o600 });
      symlinkSync(outsideTarget, join(dir, "deepseek.json"));
      assert.equal(store.get("deepseek", "k", now + 10), undefined);
      store.set("deepseek", { key: "k", createdAt: now, expiresAt: now + 60_000, report: sampleReport(10, now) }, now);
      assert.equal(lstatSync(join(dir, "deepseek.json")).isSymbolicLink(), true);
      assert.equal(readFileSync(outsideTarget, "utf8"), outsideContent);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")("disk cache store does not block on FIFO salt or provider files", () => {
  const dir = makeTempDir();
  try {
    execFileSync("mkfifo", ["-m", "600", join(dir, ".salt"), join(dir, "google-ai-ultra.json")]);
    const store = createDiskUsageCacheStore({ dir });
    assert.equal(store.salt(true), undefined);
    assert.equal(store.get("google-ai-ultra", "acct"), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("usageCacheDir honors PI_USAGE_CACHE_DIR, trims/resolves overrides, and respects explicit agentDir", () => {
  const previous = process.env.PI_USAGE_CACHE_DIR;
  try {
    delete process.env.PI_USAGE_CACHE_DIR;
    assert.equal(usageCacheDir("/custom/agent"), join("/custom/agent", "cache", "usage"));

    process.env.PI_USAGE_CACHE_DIR = "  ./relative-usage-cache  ";
    assert.equal(usageCacheDir(), resolve("./relative-usage-cache"));
    assert.equal(usageCacheDir("/explicit/agent"), join("/explicit/agent", "cache", "usage"));

    process.env.PI_USAGE_CACHE_DIR = "   ";
    const agentDir = process.env.PI_CODING_AGENT_DIR;
    assert.ok(agentDir);
    assert.equal(usageCacheDir(), join(agentDir, "cache", "usage"));
  } finally {
    if (previous === undefined) delete process.env.PI_USAGE_CACHE_DIR;
    else process.env.PI_USAGE_CACHE_DIR = previous;
  }
});

test("disk cache store rejects symlinked ancestors, loose permissions, and separates hashed provider IDs", () => {
  const base = makeTempDir();
  const outside = makeTempDir("pi-usage-symlink-target-");
  const now = 1_700_000_000_000;
  try {
    // Symlinked ancestor is rejected before creating nested subdirectories or reading
    symlinkSync(outside, join(base, "cache-link"));
    const linkedDir = join(base, "cache-link", "usage");
    const linkedStore = createDiskUsageCacheStore({ dir: linkedDir });
    assert.equal(linkedStore.salt(true), undefined);
    linkedStore.set(
      "google-ai-ultra",
      { key: "acct", createdAt: now, expiresAt: now + 60_000, report: sampleReport(80, now) },
      now,
    );
    assert.equal(linkedStore.get("google-ai-ultra", "acct", now + 10), undefined);
    assert.deepEqual(readdirSync(outside), []);

    // Even if the nested directory already exists behind a symlinked ancestor, fail closed
    mkdirSync(join(outside, "usage"), { mode: 0o700 });
    assert.equal(linkedStore.salt(true), undefined);
    assert.deepEqual(readdirSync(join(outside, "usage")), []);

    // Loose permissions on directory, salt file, or cache file fail closed on POSIX
    if (process.platform !== "win32") {
      const looseDir = join(base, "loose-dir");
      mkdirSync(looseDir, { mode: 0o755 });
      chmodSync(looseDir, 0o755);
      const looseDirStore = createDiskUsageCacheStore({ dir: looseDir });
      assert.equal(looseDirStore.salt(true), undefined);
      looseDirStore.set(
        "google-ai-ultra",
        { key: "acct", createdAt: now, expiresAt: now + 60_000, report: sampleReport(70, now) },
        now,
      );
      assert.deepEqual(readdirSync(looseDir), []);

      const strictDir = join(base, "strict-dir");
      const strictStore = createDiskUsageCacheStore({ dir: strictDir });
      assert.ok(strictStore.salt(true));
      strictStore.set(
        "google-ai-ultra",
        { key: "acct", createdAt: now, expiresAt: now + 60_000, report: sampleReport(75, now) },
        now,
      );
      chmodSync(join(strictDir, ".salt"), 0o644);
      assert.equal(strictStore.salt(false), undefined);
      chmodSync(join(strictDir, ".salt"), 0o600);
      assert.ok(strictStore.salt(false));

      chmodSync(join(strictDir, "google-ai-ultra.json"), 0o644);
      assert.equal(strictStore.get("google-ai-ultra", "acct", now + 10), undefined);
    }

    // Hashed provider ID cannot collide with a literal provider ID matching its SHA-256 hex digest
    const collisionDir = join(base, "collision-dir");
    const collisionStore = createDiskUsageCacheStore({ dir: collisionDir });
    const dottedId = "custom.provider";
    const digestId = createHash("sha256").update(dottedId).digest("hex");
    collisionStore.set(
      dottedId,
      { key: "same-key", createdAt: now, expiresAt: now + 60_000, report: sampleReport(91, now) },
      now,
    );
    collisionStore.set(
      digestId,
      { key: "same-key", createdAt: now, expiresAt: now + 60_000, report: sampleReport(42, now) },
      now,
    );
    collisionStore.set(
      "MyProvider",
      { key: "same-key", createdAt: now, expiresAt: now + 60_000, report: sampleReport(63, now) },
      now,
    );
    collisionStore.set(
      "myprovider",
      { key: "same-key", createdAt: now, expiresAt: now + 60_000, report: sampleReport(27, now) },
      now,
    );
    assert.equal(collisionStore.get(dottedId, "same-key", now + 10)?.report.buckets[0]?.remaining, 91);
    assert.equal(collisionStore.get(digestId, "same-key", now + 10)?.report.buckets[0]?.remaining, 42);
    assert.equal(collisionStore.get("MyProvider", "same-key", now + 10)?.report.buckets[0]?.remaining, 63);
    assert.equal(collisionStore.get("myprovider", "same-key", now + 10)?.report.buckets[0]?.remaining, 27);
  } finally {
    rmSync(base, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("usageExtension hydrates fresh disk cache across restarts without refetching and never writes raw secrets", async () => {
  const startNow = Date.parse("2026-04-20T03:19:18Z");
  vi.useFakeTimers();
  vi.setSystemTime(startNow);
  const secretToken = "ya29.super-secret-oauth-token-must-not-hit-disk";
  let remaining = 98;
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    assert.equal(String(input), QUOTA_URL);
    return jsonResponse({
      remainingPercentage: remaining,
      resetTime: "2026-04-20T05:49:18Z",
      modelUsages: [{ modelId: "gemini-4-neon", usedPercentage: 100 - remaining }],
    });
  });

  const makeSession = (
    token = secretToken,
    select?: (title: string, options: string[]) => Promise<string | undefined>,
  ) => {
    const mock = createMockPi();
    usageExtension(mock.pi);
    const command = mock.commands.get("usage");
    assert.ok(command);
    const ctxState = createMockContext({
      mode: "rpc",
      hasUI: true,
      model: GOOGLE_MODEL,
      select,
      modelRegistry: {
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token }),
        getProviderAuth: async () => ({ auth: { apiKey: token }, source: "OAuth" }),
        getAvailable: () => [GOOGLE_MODEL],
        getAll: () => [GOOGLE_MODEL],
      },
    });
    return { mock, command, ...ctxState };
  };

  try {
    // Session 1: misses cache, fetches once, persists to disk
    const s1 = makeSession();
    for (const handler of s1.mock.events.get("session_start") ?? []) await handler({}, s1.ctx);
    await vi.waitFor(() => assert.equal(s1.statuses.get("usage"), "google 98% ↻ 2h30m"));
    assert.equal(fetchMock.mock.calls.length, 1);

    // Verify disk files contain no raw secrets
    const cacheDir = usageCacheDir();
    for (const file of readdirSync(cacheDir)) {
      const text = readFileSync(join(cacheDir, file), "utf8");
      assert.doesNotMatch(text, new RegExp(secretToken.replace(/\./gu, "\\."), "u"));
    }

    for (const handler of s1.mock.events.get("session_shutdown") ?? []) await handler({}, s1.ctx);

    // Session 2 (3 minutes later, fresh restart): hydrates from disk cache with 0 network calls
    vi.setSystemTime(startNow + 3 * 60_000);
    remaining = 75;
    let menuStep = 0;
    const s2 = makeSession(secretToken, async () => {
      menuStep += 1;
      return menuStep === 1 ? "Refresh current usage" : undefined;
    });
    for (const handler of s2.mock.events.get("session_start") ?? []) await handler({}, s2.ctx);
    await vi.waitFor(() => assert.equal(s2.statuses.get("usage"), "google 98% ↻ 2h27m"));
    assert.equal(fetchMock.mock.calls.length, 1);

    // Scheduled background refresh fires after the remaining 2 minutes (not a full 5 minutes)
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await vi.waitFor(() => assert.equal(s2.statuses.get("usage"), "google 75% ↻ 2h25m"));
    assert.equal(fetchMock.mock.calls.length, 2);

    // Manual Refresh via /usage forces a live fetch and updates the disk cache
    remaining = 60;
    await s2.command.handler("", s2.ctx);
    assert.equal(fetchMock.mock.calls.length, 3);
    assert.equal(s2.statuses.get("usage"), "google 60% ↻ 2h25m");

    for (const handler of s2.mock.events.get("session_shutdown") ?? []) await handler({}, s2.ctx);

    // Session 3 (different credential): does not reuse previous account's disk cache
    remaining = 40;
    const s3 = makeSession("ya29.different-account-token");
    for (const handler of s3.mock.events.get("session_start") ?? []) await handler({}, s3.ctx);
    await vi.waitFor(() => assert.equal(s3.statuses.get("usage"), "google 40% ↻ 2h25m"));
    assert.equal(fetchMock.mock.calls.length, 4);

    for (const handler of s3.mock.events.get("session_shutdown") ?? []) await handler({}, s3.ctx);

    // Session 4 (back to original credential, still fresh): reuses persisted 60% entry with 0 network calls
    const s4 = makeSession(secretToken);
    for (const handler of s4.mock.events.get("session_start") ?? []) await handler({}, s4.ctx);
    await vi.waitFor(() => assert.equal(s4.statuses.get("usage"), "google 60% ↻ 2h25m"));
    assert.equal(fetchMock.mock.calls.length, 4);

    for (const handler of s4.mock.events.get("session_shutdown") ?? []) await handler({}, s4.ctx);
  } finally {
    fetchMock.mockRestore();
  }
});

test("usageExtension skips expired disk cache after TTL and refreshes cleanly on in-process session replacement", async () => {
  const startNow = Date.parse("2026-04-20T03:19:18Z");
  vi.useFakeTimers();
  vi.setSystemTime(startNow);
  let remaining = 95;
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    jsonResponse({
      remainingPercentage: remaining,
      resetTime: "2026-04-20T05:49:18Z",
    }),
  );

  const makeCtx = () =>
    createMockContext({
      mode: "rpc",
      hasUI: true,
      model: GOOGLE_MODEL,
      modelRegistry: {
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "ya29.ttl-test-token" }),
        getProviderAuth: async () => ({ auth: { apiKey: "ya29.ttl-test-token" }, source: "OAuth" }),
        getAvailable: () => [GOOGLE_MODEL],
        getAll: () => [GOOGLE_MODEL],
      },
    });

  try {
    const mock = createMockPi();
    usageExtension(mock.pi);
    const first = makeCtx();
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, first.ctx);
    await vi.waitFor(() => assert.equal(first.statuses.get("usage"), "google 95% ↻ 2h30m"));
    assert.equal(fetchMock.mock.calls.length, 1);

    // In-process session_start #2 (e.g. /new) fetches fresh usage rather than reusing pre-switch cache
    remaining = 88;
    const second = makeCtx();
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, second.ctx);
    await vi.waitFor(() => assert.equal(second.statuses.get("usage"), "google 88% ↻ 2h30m"));
    assert.equal(fetchMock.mock.calls.length, 2);

    for (const handler of mock.events.get("session_shutdown") ?? []) await handler({}, second.ctx);

    // Advance past CACHE_TTL_MS: new instance must hit network
    vi.setSystemTime(startNow + CACHE_TTL_MS + 1_000);
    remaining = 50;
    const mock2 = createMockPi();
    usageExtension(mock2.pi);
    const third = makeCtx();
    for (const handler of mock2.events.get("session_start") ?? []) await handler({}, third.ctx);
    await vi.waitFor(() => assert.equal(third.statuses.get("usage"), "google 50% ↻ 2h25m"));
    assert.equal(fetchMock.mock.calls.length, 3);

    for (const handler of mock2.events.get("session_shutdown") ?? []) await handler({}, third.ctx);
  } finally {
    fetchMock.mockRestore();
  }
});

test("usageExtension isolates persisted disk cache entries across OpenAI companion clientId and mode changes", async () => {
  const startNow = Date.parse("2026-04-20T03:19:18Z");
  vi.useFakeTimers();
  vi.setSystemTime(startNow);
  const root = makeTempDir("pi-usage-openai-cache-");
  const cacheDir = join(root, "cache");
  const settingsPath = join(root, "pi-usage.json");
  const openaiModel = {
    id: "gpt-6.1-sol",
    name: "GPT",
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
  };
  const codexModel = {
    ...openaiModel,
    provider: "openai-codex",
    baseUrl: "https://chatgpt.com/backend-api/codex",
  };
  const codexAccess = `e30.${Buffer.from(
    JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-shared" } }),
  ).toString("base64url")}.sig`;
  const codexCred = {
    type: "oauth",
    access: codexAccess,
    refresh: "codex-refresh",
    accountId: "acct-shared",
    expires: startNow + 3_600_000,
  };
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url === "https://chatgpt.com/backend-api/wham/usage") {
      return jsonResponse({
        rate_limit: {
          primary_window: {
            used_percent: 20,
            limit_window_seconds: 18_000,
            reset_at: Math.floor((startNow + 3_600_000) / 1_000),
          },
        },
      });
    }
    if (url === "https://chatgpt.com/backend-api/wham/usage/chatpass/apps") {
      return jsonResponse({
        items: [
          {
            id: "oaiapp_alpha",
            allowed_usage_percent: 85,
            windows: [
              {
                used_percent: 15,
                limit_window_seconds: 604_800,
                reset_at: Math.floor((startNow + 86_400_000) / 1_000),
              },
            ],
          },
          {
            id: "oaiapp_beta",
            allowed_usage_percent: 35,
            windows: [
              {
                used_percent: 65,
                limit_window_seconds: 604_800,
                reset_at: Math.floor((startNow + 86_400_000) / 1_000),
              },
            ],
          },
        ],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  const runSession = async (clientId: string, companionEnabled: boolean) => {
    writeFileSync(settingsPath, JSON.stringify({ openaiUseCodexUsage: companionEnabled }), "utf8");
    const settingsRuntime = createUsageSettingsRuntime(settingsPath);
    await settingsRuntime.reload();
    const nativeCred = {
      type: "oauth",
      access: "native-shared-access",
      refresh: "native-shared-refresh",
      clientId,
      scopes: ["chatgpt.tokens.use.direct"],
      expires: startNow + 3_600_000,
    };
    const mock = createMockPi();
    usageExtension(mock.pi, {
      cacheStore: createDiskUsageCacheStore({ dir: cacheDir }),
      settingsRuntime,
      credentialReader: (id) => (id === "openai" ? nativeCred : id === "openai-codex" ? codexCred : undefined),
    });
    const command = mock.commands.get("usage");
    assert.ok(command);
    const titles: string[] = [];
    const { ctx, statuses } = createMockContext({
      mode: "rpc",
      hasUI: true,
      model: openaiModel,
      select: async (title: string) => {
        titles.push(title);
        return undefined;
      },
      modelRegistry: {
        getAvailable: () => [openaiModel, codexModel],
        getAll: () => [openaiModel, codexModel],
        getProviderAuthStatus: () => ({ configured: true }),
        getProviderAuth: async (id: string) =>
          id === "openai"
            ? { source: "OAuth", auth: { apiKey: nativeCred.access } }
            : id === "openai-codex"
              ? { source: "OAuth", auth: { apiKey: codexCred.access } }
              : undefined,
        getApiKeyAndHeaders: async (model: { provider: string }) => ({
          ok: true,
          apiKey: model.provider === "openai" ? nativeCred.access : codexCred.access,
        }),
      },
    });
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, ctx);
    await vi.waitFor(() => assert.ok(statuses.get("usage")));
    await command.handler("", ctx);
    const reportText = titles[0] ?? "";
    const statusText = statuses.get("usage");
    for (const handler of mock.events.get("session_shutdown") ?? []) await handler({}, ctx);
    return { reportText, statusText };
  };

  try {
    // Session 1: clientId = oaiapp_alpha (85% app allowance) -> fetches plan + apps (2 calls)
    const alpha1 = await runSession("oaiapp_alpha", true);
    assert.equal(fetchMock.mock.calls.length, 2);
    assert.match(alpha1.reportText, /App allowance: 85%/u);

    // Session 2: same tokens, different clientId = oaiapp_beta (35% app allowance) -> must NOT hydrate alpha's entry
    const beta1 = await runSession("oaiapp_beta", true);
    assert.equal(fetchMock.mock.calls.length, 4);
    assert.match(beta1.reportText, /App allowance: 35%/u);

    // Session 3: back to oaiapp_alpha -> hydrates alpha's persisted cache with 0 additional fetches
    const alpha2 = await runSession("oaiapp_alpha", true);
    assert.equal(fetchMock.mock.calls.length, 4);
    assert.match(alpha2.reportText, /App allowance: 85%/u);

    // Session 4: companion disabled -> web-only status, does not hydrate companion cache
    const nativeOnly = await runSession("oaiapp_alpha", false);
    assert.equal(fetchMock.mock.calls.length, 4);
    assert.equal(nativeOnly.statusText, "chatgpt usage: web only");
  } finally {
    fetchMock.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test("usageExtension does not hydrate a Claude report persisted under different usage selections", async () => {
  const startNow = Date.parse("2026-04-20T03:19:18Z");
  vi.useFakeTimers();
  vi.setSystemTime(startNow);
  vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "");
  const root = makeTempDir("pi-usage-claude-cache-");
  const settingsPath = join(root, "pi-usage.json");
  const model = {
    id: "claude-sonnet-4-6",
    name: "Claude",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
  };
  const credential = {
    type: "oauth",
    access: "sk-ant-oat-synthetic-shared",
    refresh: "synthetic-refresh",
    expires: startNow + 3_600_000,
  };
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    jsonResponse({
      five_hour: { utilization: 15 },
      extra_usage: { is_enabled: true, currency: "USD", decimal_places: 2, used_credits: 8000, monthly_limit: 10000 },
    }),
  );

  const runSession = async (claudePlanLimits: boolean, anthropicExtraUsage: boolean) => {
    writeFileSync(settingsPath, JSON.stringify({ claudePlanLimits, anthropicExtraUsage }), "utf8");
    const settingsRuntime = createUsageSettingsRuntime(settingsPath);
    await settingsRuntime.reload();
    const mock = createMockPi();
    usageExtension(mock.pi, {
      cacheStore: createDiskUsageCacheStore({ dir: join(root, "cache") }),
      settingsRuntime,
      credentialReader: (id) => (id === "anthropic" ? credential : undefined),
    });
    const { ctx, statuses } = createMockContext({
      mode: "rpc",
      hasUI: true,
      model,
      modelRegistry: {
        getAvailable: () => [model],
        getAll: () => [model],
        getProviderAuthStatus: () => ({ configured: true }),
        getProviderAuth: async () => ({ source: "OAuth", auth: { apiKey: credential.access } }),
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: credential.access }),
      },
    });
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, ctx);
    await vi.waitFor(() => assert.match(statuses.get("usage") ?? "", /\d/u));
    const status = statuses.get("usage") ?? "";
    for (const handler of mock.events.get("session_shutdown") ?? []) await handler({}, ctx);
    return status;
  };

  try {
    assert.match(await runSession(false, true), /\$20\.00 left/u);
    assert.equal(fetchMock.mock.calls.length, 1);

    // Same credential, different selection: must not reuse the extra-usage-only report
    assert.match(await runSession(true, false), /85%/u);
    assert.equal(fetchMock.mock.calls.length, 2);
    await runSession(true, true);
    assert.equal(fetchMock.mock.calls.length, 3);

    // Back to the first selection: its own entry is still reusable
    assert.match(await runSession(false, true), /\$20\.00 left/u);
    assert.equal(fetchMock.mock.calls.length, 3);
  } finally {
    fetchMock.mockRestore();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
