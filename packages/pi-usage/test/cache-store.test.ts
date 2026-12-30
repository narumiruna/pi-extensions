import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import usageExtension, {
  createDiskUsageCacheStore,
  USAGE_CACHE_VERSION,
  type UsageReport,
  usageCacheDir,
} from "../src/index.js";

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

    // Symlinked cache file is never read or followed
    const outsideTarget = join(makeTempDir("pi-usage-outside-"), "target.json");
    try {
      writeFileSync(
        outsideTarget,
        JSON.stringify({
          version: USAGE_CACHE_VERSION,
          providerId: "deepseek",
          entries: [{ key: "k", createdAt: now, expiresAt: now + 60_000, report: sampleReport(50, now) }],
        }),
        "utf8",
      );
      symlinkSync(outsideTarget, join(dir, "deepseek.json"));
      assert.equal(store.get("deepseek", "k", now + 10), undefined);
    } finally {
      rmSync(join(outsideTarget, ".."), { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
