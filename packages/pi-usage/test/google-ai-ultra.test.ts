import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import usageExtension, {
  formatUsageReport,
  formatUsageStatusline,
  normalizeGoogleAIUltraUsagePayload,
  queryProviderUsage,
  type ResolvedUsageAuth,
  resolveUsageAuth,
  SUPPORTED_ADAPTERS,
  type UsageProviderAdapter,
} from "../src/index.js";
import { resolveUsageAdapter } from "../src/query.js";

const GOOGLE_MODEL = {
  id: "gemini-4-neon",
  name: "Gemini Neon",
  provider: "google-ai-ultra",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
};

const QUOTA_URL = "https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota";

const SAMPLE_PAYLOAD = {
  remainingPercentage: 98,
  resetTime: "2026-04-20T05:49:18Z",
  modelUsages: [{ modelId: "gemini-4-neon", usedPercentage: 2 }, { modelId: "gemini-3.1-pro-preview" }],
};

function googleAdapter(): UsageProviderAdapter {
  const candidate = SUPPORTED_ADAPTERS.find((adapter) => adapter.id === "google-ai-ultra");
  assert.ok(candidate);
  return candidate;
}

const adapter = googleAdapter();

function googleAuth(token = "ya29.synthetic-google-oauth-token"): ResolvedUsageAuth {
  return {
    apiKey: token,
    headers: { Authorization: `Bearer ${token}` },
    fingerprint: "fingerprint",
    secrets: [token, `Bearer ${token}`],
    model: GOOGLE_MODEL as never,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("normalizeGoogleAIUltraUsagePayload normalizes quota, resetTime, and modelUsages", () => {
  const report = normalizeGoogleAIUltraUsagePayload(SAMPLE_PAYLOAD, 1_776_654_558_000);

  assert.equal(report.providerId, "google-ai-ultra");
  assert.equal(report.providerName, "Google AI Ultra");
  assert.equal(report.source, "google-ai-ultra-quota");
  assert.deepEqual(report.semantics, {
    kind: "consumer-subscription",
    label: "Google AI Ultra subscription quota",
  });
  assert.deepEqual(report.buckets, [
    {
      id: "quota",
      label: "Quota",
      used: 2,
      remaining: 98,
      limit: 100,
      unit: "percent",
      resetsAt: Math.floor(Date.parse("2026-04-20T05:49:18Z") / 1_000),
    },
  ]);
  assert.deepEqual(report.metrics, [
    { id: "model-usage:gemini-4-neon", label: "gemini-4-neon", value: 2, unit: "percent" },
    { id: "model-usage:gemini-3.1-pro-preview", label: "gemini-3.1-pro-preview", value: 0, unit: "percent" },
  ]);
});

test("normalizeGoogleAIUltraUsagePayload handles proto3 omitted zero remainingPercentage", () => {
  const report = normalizeGoogleAIUltraUsagePayload(
    {
      resetTime: "2026-04-20T05:49:18Z",
      modelUsages: [{ modelId: "gemini-4-neon", usedPercentage: 100 }],
    },
    1_776_654_558_000,
  );

  assert.equal(report.buckets[0]?.remaining, 0);
  assert.equal(report.buckets[0]?.used, 100);
  assert.equal(report.metrics[0]?.value, 100);
});

test("normalizeGoogleAIUltraUsagePayload rejects empty and invalid payloads", () => {
  assert.throws(() => normalizeGoogleAIUltraUsagePayload(null as never, 1), /JSON object/u);
  assert.throws(() => normalizeGoogleAIUltraUsagePayload({}, 1), /did not contain quota data/u);
  assert.throws(() => normalizeGoogleAIUltraUsagePayload({ remainingPercentage: -1 }, 1), /between 0 and 100/u);
  assert.throws(() => normalizeGoogleAIUltraUsagePayload({ remainingPercentage: 101 }, 1), /between 0 and 100/u);
  assert.throws(() => normalizeGoogleAIUltraUsagePayload({ remainingPercentage: "90" }, 1), /between 0 and 100/u);
  assert.throws(
    () => normalizeGoogleAIUltraUsagePayload({ remainingPercentage: 80, resetTime: "not-a-timestamp" }, 1),
    /valid timestamp/u,
  );
  assert.throws(
    () => normalizeGoogleAIUltraUsagePayload({ remainingPercentage: 80, modelUsages: "invalid" }, 1),
    /must be an array/u,
  );
  assert.throws(
    () =>
      normalizeGoogleAIUltraUsagePayload(
        { remainingPercentage: 80, modelUsages: [{ modelId: "gemini-4-neon", usedPercentage: 150 }] },
        1,
      ),
    /between 0 and 100/u,
  );
});

test("Google AI Ultra formatting renders statusline countdown and report model breakdown", () => {
  const nowMs = Date.parse("2026-04-20T03:19:18Z");
  const report = normalizeGoogleAIUltraUsagePayload(SAMPLE_PAYLOAD, nowMs);

  assert.equal(formatUsageStatusline(report, undefined, nowMs), "google 98% ↻ 2h30m");
  const withoutReset = normalizeGoogleAIUltraUsagePayload({ remainingPercentage: 98 }, nowMs);
  assert.equal(formatUsageStatusline(withoutReset, undefined, nowMs), "google quota:98%");

  const formatted = formatUsageReport(report, "current");
  assert.match(formatted, /Google AI Ultra Usage · Current/);
  assert.match(formatted, /Quota:\s+\[█{19,20}░?\] 98% left/);
  assert.match(formatted, /Model usage:/);
  assert.match(formatted, /gemini-4-neon:\s+2% used/);
  assert.match(formatted, /gemini-3\.1-pro-preview:\s+0% used/);
});

test("Google AI Ultra adapter queries the official generativelanguage quota endpoint with OAuth Bearer", async () => {
  const seen: Array<{ url: string; auth: string | null }> = [];
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const headers = new Headers(init?.headers);
    seen.push({
      url: String(input),
      auth: headers.get("authorization"),
    });
    return jsonResponse(SAMPLE_PAYLOAD);
  });
  try {
    const report = await queryProviderUsage(
      adapter,
      googleAuth("ya29.test-token"),
      new AbortController().signal,
      2_000,
      async () => undefined,
    );
    assert.equal(report.providerId, "google-ai-ultra");
    assert.equal(report.buckets[0]?.remaining, 98);
    assert.deepEqual(seen, [
      {
        url: QUOTA_URL,
        auth: "Bearer ya29.test-token",
      },
    ]);
  } finally {
    fetchMock.mockRestore();
  }
});

test("Google AI Ultra auth resolution accepts OAuth credentials and rejects non-OAuth credentials", async () => {
  const oauthContext = createMockContext({
    model: GOOGLE_MODEL,
    modelRegistry: {
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "ya29.oauth-access-token" }),
      getProviderAuth: async () => ({ auth: { apiKey: "ya29.oauth-access-token" }, source: "OAuth" }),
      getAvailable: () => [GOOGLE_MODEL],
      getAll: () => [GOOGLE_MODEL],
    },
  });
  const resolved = await resolveUsageAuth(oauthContext.ctx, adapter);
  assert.ok(resolved);
  assert.equal(resolved.headers.Authorization, "Bearer ya29.oauth-access-token");

  // Real Pi google-ai-ultra OAuth returns Authorization header without apiKey
  const oauthHeaderContext = createMockContext({
    model: GOOGLE_MODEL,
    modelRegistry: {
      getApiKeyAndHeaders: async () => ({
        ok: true,
        headers: { Authorization: "Bearer ya29.oauth-header-token" },
      }),
      getProviderAuth: async () => ({
        auth: { headers: { Authorization: "Bearer ya29.oauth-header-token" } },
        source: "OAuth",
      }),
      getAvailable: () => [GOOGLE_MODEL],
      getAll: () => [GOOGLE_MODEL],
    },
  });
  const resolvedHeader = await resolveUsageAuth(oauthHeaderContext.ctx, adapter);
  assert.ok(resolvedHeader);
  assert.equal(resolvedHeader.headers.Authorization, "Bearer ya29.oauth-header-token");

  const apiKeyContext = createMockContext({
    model: GOOGLE_MODEL,
    modelRegistry: {
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "AIzaSySyntheticPlainApiKey" }),
      getProviderAuth: async () => ({ auth: { apiKey: "AIzaSySyntheticPlainApiKey" }, source: "API key" }),
      getAvailable: () => [GOOGLE_MODEL],
      getAll: () => [GOOGLE_MODEL],
    },
  });
  await assert.rejects(() => resolveUsageAuth(apiKeyContext.ctx, adapter), /OAuth Bearer authentication/u);

  // Non-OAuth credentials must still fail closed even when a manual Authorization header is present
  const nonOAuthBearerContext = createMockContext({
    model: GOOGLE_MODEL,
    modelRegistry: {
      getApiKeyAndHeaders: async () => ({
        ok: true,
        apiKey: "AIzaSySyntheticPlainApiKey",
        headers: { Authorization: "Bearer custom-non-oauth-token" },
      }),
      getProviderAuth: async () => ({
        auth: {
          apiKey: "AIzaSySyntheticPlainApiKey",
          headers: { Authorization: "Bearer custom-non-oauth-token" },
        },
        source: "API key",
      }),
      getAvailable: () => [GOOGLE_MODEL],
      getAll: () => [GOOGLE_MODEL],
    },
  });
  await assert.rejects(() => resolveUsageAuth(nonOAuthBearerContext.ctx, adapter), /OAuth Bearer authentication/u);

  // Missing providerResult source or missing providerResult also fails closed
  const missingSourceContext = createMockContext({
    model: GOOGLE_MODEL,
    modelRegistry: {
      getApiKeyAndHeaders: async () => ({
        ok: true,
        headers: { Authorization: "Bearer untrusted-header-token" },
      }),
      getProviderAuth: async () => ({
        auth: { headers: { Authorization: "Bearer untrusted-header-token" } },
      }),
      getAvailable: () => [GOOGLE_MODEL],
      getAll: () => [GOOGLE_MODEL],
    },
  });
  await assert.rejects(() => resolveUsageAuth(missingSourceContext.ctx, adapter), /OAuth Bearer authentication/u);

  const missingProviderAuthContext = createMockContext({
    model: GOOGLE_MODEL,
    modelRegistry: {
      getApiKeyAndHeaders: async () => ({
        ok: true,
        headers: { Authorization: "Bearer untrusted-model-only-token" },
      }),
      getProviderAuth: async () => undefined,
      getAvailable: () => [GOOGLE_MODEL],
      getAll: () => [GOOGLE_MODEL],
    },
  });
  await assert.rejects(() => resolveUsageAuth(missingProviderAuthContext.ctx, adapter), /OAuth Bearer authentication/u);
});

test("Google AI Ultra usage ignores model-level Authorization overrides and sends only the OAuth token", async () => {
  const contextWith = (providerHeaders: Record<string, string>) =>
    createMockContext({
      model: GOOGLE_MODEL,
      modelRegistry: {
        getApiKeyAndHeaders: async () => ({ ok: true, headers: { Authorization: "Bearer model-override-token" } }),
        getProviderAuth: async () => ({ auth: { headers: providerHeaders }, source: "OAuth" }),
        getAvailable: () => [GOOGLE_MODEL],
        getAll: () => [GOOGLE_MODEL],
      },
    }).ctx;

  const resolved = await resolveUsageAuth(contextWith({ Authorization: "Bearer ya29.oauth-token" }), adapter);
  assert.equal(resolved?.apiKey, "ya29.oauth-token");
  assert.deepEqual(resolved?.headers, { Authorization: "Bearer ya29.oauth-token" });
  assert.ok(resolved?.secrets.includes("Bearer model-override-token"));

  await assert.rejects(() => resolveUsageAuth(contextWith({}), adapter), /OAuth Bearer authentication/u);
});

test("ordinary google provider models on generativelanguage.googleapis.com are not misclassified as google-ai-ultra", async () => {
  const plainGoogleModel = {
    id: "gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    provider: "google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  };
  const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"));
  const mock = createMockPi();
  usageExtension(mock.pi, { cacheStore: null });
  const { ctx, statuses } = createMockContext({
    mode: "rpc",
    hasUI: true,
    model: plainGoogleModel,
    modelRegistry: {
      getProvider: (id: string) =>
        id === "google" ? { baseUrl: "https://generativelanguage.googleapis.com/v1beta" } : undefined,
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "AIzaSySyntheticPlainApiKey" }),
      getProviderAuth: async () => ({ auth: { apiKey: "AIzaSySyntheticPlainApiKey" }, source: "API key" }),
      getAvailable: () => [plainGoogleModel],
      getAll: () => [plainGoogleModel],
    },
  });

  try {
    assert.equal(resolveUsageAdapter(ctx, "google"), undefined);
    assert.equal(resolveUsageAdapter(ctx, "google-ai-ultra")?.id, "google-ai-ultra");

    for (const handler of mock.events.get("session_start") ?? []) {
      await handler({}, ctx);
    }
    assert.equal(statuses.get("usage"), undefined);
    assert.equal(fetchMock.mock.calls.length, 0);

    for (const handler of mock.events.get("session_shutdown") ?? []) {
      await handler({}, ctx);
    }
  } finally {
    fetchMock.mockRestore();
  }
});

test("Google AI Ultra publishes statusline and /usage menu through the extension lifecycle", async () => {
  const nowMs = Date.parse("2026-04-20T03:19:18Z");
  vi.useFakeTimers();
  vi.setSystemTime(nowMs);
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    assert.equal(String(input), QUOTA_URL);
    return jsonResponse(SAMPLE_PAYLOAD);
  });
  const mock = createMockPi();
  usageExtension(mock.pi, { cacheStore: null });
  const command = mock.commands.get("usage");
  assert.ok(command);

  const titles: string[] = [];
  const { ctx, statuses } = createMockContext({
    mode: "rpc",
    hasUI: true,
    model: GOOGLE_MODEL,
    select: async (title: string) => {
      titles.push(title);
      return undefined;
    },
    modelRegistry: {
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "ya29.live-google-token" }),
      getProviderAuth: async () => ({ auth: { apiKey: "ya29.live-google-token" }, source: "OAuth" }),
      getAvailable: () => [GOOGLE_MODEL],
      getAll: () => [GOOGLE_MODEL],
    },
  });

  try {
    for (const handler of mock.events.get("session_start") ?? []) {
      await handler({}, ctx);
    }
    await vi.waitFor(() => assert.equal(statuses.get("usage"), "google 98% ↻ 2h30m"));
    assert.equal(fetchMock.mock.calls.length, 1);

    await command.handler("", ctx);
    assert.match(titles[0] ?? "", /google-ai-ultra Usage · Current/);
    assert.match(titles[0] ?? "", /gemini-4-neon:\s+2% used/);
    assert.equal(fetchMock.mock.calls.length, 1);

    for (const handler of mock.events.get("session_shutdown") ?? []) {
      await handler({}, ctx);
    }
  } finally {
    fetchMock.mockRestore();
  }
});
