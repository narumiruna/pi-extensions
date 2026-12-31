import assert from "node:assert/strict";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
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
import { DEFAULT_USAGE_SETTINGS, type UsageSettingsRuntime, type UsageSettingsState } from "../src/settings.js";
import { openRouterModel, routerResponse, usageApiRuntime } from "./fixtures/usage-api-runtime.js";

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

function googleGrant(access: string) {
  return { type: "oauth" as const, access, refresh: "synthetic-google-refresh", expires: Date.now() + 3_600_000 };
}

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

test("Google AI Ultra resetTime requires a real calendar date, time and offset", () => {
  for (const resetTime of [
    "",
    "0",
    "1",
    "2028",
    "2026-02-30T12:00:00Z",
    "2026-04-20T05:49:18",
    "2026-04-20T24:00:00Z",
  ]) {
    assert.throws(() => normalizeGoogleAIUltraUsagePayload({ resetTime }, 1), /valid timestamp/u);
  }
  const report = normalizeGoogleAIUltraUsagePayload({ resetTime: "2028-02-29T06:49:18.123456789+01:00" }, 1);
  assert.equal(report.buckets[0]?.resetsAt, Date.parse("2028-02-29T05:49:18Z") / 1_000);
});

test("Google AI Ultra formatting renders statusline countdown and report model breakdown", () => {
  const nowMs = Date.parse("2026-04-20T03:19:18Z");
  const report = normalizeGoogleAIUltraUsagePayload(SAMPLE_PAYLOAD, nowMs);

  assert.equal(formatUsageStatusline(report, undefined, nowMs), "google 98% ↻ 2h30m");
  const withoutReset = normalizeGoogleAIUltraUsagePayload({ remainingPercentage: 98 }, nowMs);
  assert.equal(formatUsageStatusline(withoutReset, undefined, nowMs), "google quota:98%");

  const providerOnly = { template: "{provider}", window: "", countdown: "" };
  for (const sample of [report, withoutReset]) {
    assert.equal(formatUsageStatusline(sample, undefined, nowMs, true, "remaining", providerOnly), "google");
  }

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
  const resolved = await resolveUsageAuth(oauthContext.ctx, adapter, undefined, () =>
    googleGrant("ya29.oauth-access-token"),
  );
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
  const resolvedHeader = await resolveUsageAuth(
    oauthHeaderContext.ctx,
    adapter,
    undefined,
    () => undefined,
    () => ({
      ok: true,
      candidates: [googleGrant("ya29.oauth-header-token")],
      offeredCount: 1,
    }),
  );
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

test("Google AI Ultra rejects ambiguous or mismatched runtime authentication", async () => {
  const grant = googleGrant("ya29.active");
  const bearer = `Bearer ${grant.access}`;
  const contextWith = (headers: Record<string, string | null>, apiKey?: string) =>
    createMockContext({
      model: GOOGLE_MODEL,
      modelRegistry: {
        getApiKeyAndHeaders: async () => ({ ok: true, headers, apiKey }),
        getProviderAuth: async () => ({ auth: { headers: { Authorization: bearer } }, source: "OAuth" }),
        getAvailable: () => [GOOGLE_MODEL],
        getAll: () => [GOOGLE_MODEL],
      },
    }).ctx;

  const invalidHeaders: Record<string, string | null>[] = [
    {},
    { Authorization: null },
    { Authorization: "" },
    { Authorization: "Bearer model-override-token" },
    { Authorization: bearer, authorization: "Bearer model-override-token" },
    { Authorization: bearer, "x-goog-api-key": "other" },
  ];
  for (const headers of invalidHeaders) {
    await assert.rejects(
      () => resolveUsageAuth(contextWith(headers), adapter, undefined, () => grant),
      /OAuth Bearer/u,
    );
  }
  await assert.rejects(
    () => resolveUsageAuth(contextWith({ Authorization: bearer }, "different"), adapter, undefined, () => grant),
    /OAuth Bearer/u,
  );

  const ctx = contextWith({ authorization: bearer });
  for (const credential of [
    undefined,
    googleGrant("ya29.other"),
    { ...grant, expires: 0 },
    { ...grant, refresh: "" },
  ]) {
    await assert.rejects(() => resolveUsageAuth(ctx, adapter, undefined, () => credential), /OAuth/u);
  }
  const resolveWith = (refresh: string) =>
    resolveUsageAuth(
      ctx,
      adapter,
      undefined,
      () => undefined,
      () => ({
        ok: true,
        candidates: [grant, { ...grant, refresh }],
      }),
    );
  await assert.rejects(() => resolveWith("conflicting"), /matching OAuth grant/u);
  const match = await resolveWith(grant.refresh);
  assert.deepEqual(match?.headers, { Authorization: bearer });
  assert.ok(match?.secrets.includes(grant.refresh));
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
  usageExtension(mock.pi);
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
  usageExtension(mock.pi, { credentialReader: () => googleGrant("ya29.live-google-token") });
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

for (const route of ["another", "all", "all-late-grant", "all-selection-event"] as const) {
  test(`Google AI Ultra ${route} menu path replaces a stale account report when the Google account changes`, async () => {
    const openrouterModel = {
      id: "router-model",
      name: "Router Model",
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
    };
    let googleToken = `ya29.${route}-account-a`;
    let googleQueried = false;
    const sessionManager = { getSessionId: () => "google-menu" };
    let confirming = false;
    let rotated = false;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("openrouter.ai")) {
        return jsonResponse({ data: { limit: 100, limit_remaining: 75, usage: 25 } });
      }
      assert.equal(url, QUOTA_URL);
      googleQueried = true;
      return jsonResponse(SAMPLE_PAYLOAD);
    });
    const mock = createMockPi();
    usageExtension(mock.pi, {
      credentialReader: (id) => {
        if (id !== GOOGLE_MODEL.provider) return undefined;
        const grant = googleGrant(googleToken);
        if (confirming && !rotated) {
          rotated = true;
          if (route === "all-selection-event") {
            mock.eventBus.emit("accounts:selection-committed:v1", {
              session: sessionManager,
              sessionId: sessionManager.getSessionId(),
              providerId: GOOGLE_MODEL.provider,
            });
          } else {
            googleToken = "ya29.account-b";
          }
        }
        return grant;
      },
    });
    const command = mock.commands.get("usage");
    assert.ok(command);

    const titles: string[] = [];
    const selections =
      route === "another"
        ? ["View another configured provider…", "Google AI Ultra", "Close"]
        : ["View all configured providers…", "Close"];
    const { ctx } = createMockContext({
      mode: "rpc",
      hasUI: true,
      model: openrouterModel,
      sessionManager,
      select: async (title: string) => {
        titles.push(title);
        return selections.shift();
      },
      modelRegistry: {
        getApiKeyAndHeaders: async (model: { provider: string }) => {
          if (model.provider === "openrouter") {
            if (googleQueried && !rotated) {
              if (route === "all-late-grant" || route === "all-selection-event") confirming = true;
              else {
                rotated = true;
                googleToken = "ya29.account-b";
              }
            }
            return { ok: true, apiKey: "sk-or-test" };
          }
          return { ok: true, apiKey: googleToken };
        },
        getProviderAuth: async (provider: string) =>
          provider === "openrouter"
            ? { auth: { apiKey: "sk-or-test" }, source: "API key" }
            : { auth: { apiKey: googleToken }, source: "OAuth" },
        getProviderAuthStatus: (provider: string) => ({
          configured: provider === "openrouter" || provider === "google-ai-ultra",
          source: provider === "google-ai-ultra" ? "OAuth" : "API key",
        }),
        getProviderDisplayName: (provider: string) => (provider === "google-ai-ultra" ? "Google AI Ultra" : provider),
        getAvailable: () => [openrouterModel, GOOGLE_MODEL],
        getAll: () => [openrouterModel, GOOGLE_MODEL],
      },
    });

    try {
      for (const handler of mock.events.get("session_start") ?? []) {
        await handler({}, ctx);
      }
      await command.handler("", ctx);
      assert.equal(googleQueried, true);
      assert.equal(rotated, true);
      const finalTitle = titles.at(-1) ?? "";
      assert.doesNotMatch(finalTitle, /98% left/);
      assert.match(finalTitle, /The account changed while checking usage\. Refresh to try again\./);
    } finally {
      for (const handler of mock.events.get("session_shutdown") ?? []) {
        await handler({}, ctx);
      }
      fetchMock.mockRestore();
    }
  });
}

test("Google AI Ultra View all replaces a stale current Google report when the account changes during subscription revalidation", async () => {
  const nowMs = Date.parse("2026-04-20T03:19:18Z");
  vi.useFakeTimers();
  vi.setSystemTime(nowMs);
  const anthropicModel = {
    id: "claude-sonnet-4-5",
    name: "Claude Sonnet",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
  };
  let googleToken = "ya29.revalidate-account-a";
  let googleAccountBFetches = 0;
  let anthropicFetches = 0;
  let rotated = false;
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.includes("anthropic.com")) {
      anthropicFetches += 1;
      return jsonResponse({
        extra_usage: { is_enabled: true, currency: "USD", decimal_places: 2, used_credits: 1200, monthly_limit: 10000 },
      });
    }
    assert.equal(url, QUOTA_URL);
    const auth = new Headers(init?.headers).get("Authorization");
    if (auth === "Bearer ya29.account-b") {
      googleAccountBFetches += 1;
      return jsonResponse({ ...SAMPLE_PAYLOAD, remainingPercentage: 42 });
    }
    return jsonResponse(SAMPLE_PAYLOAD);
  });
  const settingsState: UsageSettingsState = {
    kind: "loaded",
    path: "/tmp/pi-usage-google-test.json",
    settings: { ...DEFAULT_USAGE_SETTINGS, claudePlanLimits: false, anthropicExtraUsage: true },
    document: { claudePlanLimits: false, anthropicExtraUsage: true },
  };
  const settingsRuntime: UsageSettingsRuntime = {
    get: () => structuredClone(settingsState),
    reload: async () => structuredClone(settingsState),
    update: async () => structuredClone(settingsState),
    updateSelectedTarget: async () => structuredClone(settingsState),
    flush: async () => undefined,
  };
  const anthropicGrant = {
    type: "oauth" as const,
    access: "sk-ant-oat01-synthetic-token",
    refresh: "synthetic-refresh",
    expires: nowMs + 3_600_000,
  };
  let anthropicAuthReadsAfterFetch = 0;
  const mock = createMockPi();
  usageExtension(mock.pi, {
    settingsRuntime,
    credentialReader: (providerId) => (providerId === "anthropic" ? anthropicGrant : googleGrant(googleToken)),
  });
  const command = mock.commands.get("usage");
  assert.ok(command);

  const titles: string[] = [];
  const statusesAtSelect: Array<string | undefined> = [];
  const selections = ["View all configured providers…", "Close"];
  const { ctx, statuses } = createMockContext({
    mode: "rpc",
    hasUI: true,
    model: GOOGLE_MODEL,
    select: async (title: string) => {
      titles.push(title);
      statusesAtSelect.push(statuses.get("usage"));
      return selections.shift();
    },
    modelRegistry: {
      getApiKeyAndHeaders: async (model: { provider: string }) => {
        if (model.provider === "anthropic") return { ok: true, apiKey: "sk-ant-oat01-synthetic-token" };
        return { ok: true, apiKey: googleToken };
      },
      getProviderAuth: async (provider: string) => {
        if (provider === "anthropic") {
          if (anthropicFetches >= 1 && !rotated) {
            anthropicAuthReadsAfterFetch += 1;
            // Calls 1-3 happen in settled (post-fetch guard + shared-cache publish + stable check);
            // call 4 happens in gated revalidation, strictly after revalidateCurrent().
            if (anthropicAuthReadsAfterFetch >= 4) {
              rotated = true;
              googleToken = "ya29.account-b";
            }
          }
          return { auth: { apiKey: "sk-ant-oat01-synthetic-token" }, source: "OAuth" };
        }
        return { auth: { apiKey: googleToken }, source: "OAuth" };
      },
      getProviderAuthStatus: (provider: string) => ({
        configured: provider === "anthropic" || provider === "google-ai-ultra",
        source: "OAuth",
      }),
      getProviderDisplayName: (provider: string) => (provider === "google-ai-ultra" ? "Google AI Ultra" : provider),
      getAvailable: () => [GOOGLE_MODEL, anthropicModel],
      getAll: () => [GOOGLE_MODEL, anthropicModel],
    },
  });

  try {
    for (const handler of mock.events.get("session_start") ?? []) {
      await handler({}, ctx);
    }
    await vi.waitFor(() => assert.equal(statuses.get("usage"), "google 98% ↻ 2h30m"));
    await command.handler("", ctx);
    assert.equal(rotated, true);
    assert.equal(googleAccountBFetches, 0);
    assert.deepEqual(statusesAtSelect, ["google 98% ↻ 2h30m", undefined]);
    assert.equal(statuses.get("usage"), undefined);
    const finalTitle = titles.at(-1) ?? "";
    assert.doesNotMatch(finalTitle, /98% left/);
    assert.doesNotMatch(finalTitle, /42% left/);
    assert.match(finalTitle, /The account changed while checking usage\. Refresh to try again\./);
    assert.match(finalTitle, /\$12\.00/);
    // Ensure cleared countdown and refresh timers do not re-publish the stale account's statusline.
    await vi.advanceTimersByTimeAsync(305_000);
    assert.equal(statuses.get("usage"), undefined);
  } finally {
    for (const handler of mock.events.get("session_shutdown") ?? []) {
      await handler({}, ctx);
    }
    fetchMock.mockRestore();
    vi.useRealTimers();
  }
});

test("Google AI Ultra View all confirms Google after sibling confirmation settles", async () => {
  const anthropicModel = {
    id: "claude-sonnet-4-5",
    name: "Claude Sonnet",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
  };
  let googleToken = "ya29.sibling-account-a";
  let googleAccountBFetches = 0;
  let anthropicFetches = 0;
  let anthropicAuthReadsAfterViewAllFetch = 0;
  let siblingConfirmPending = false;
  let googleReadDuringSiblingConfirm = false;
  let rotatedDuringSiblingConfirm = false;
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.includes("anthropic.com")) {
      anthropicFetches += 1;
      return jsonResponse({
        extra_usage: { is_enabled: true, currency: "USD", decimal_places: 2, used_credits: 1200, monthly_limit: 10000 },
      });
    }
    assert.equal(url, QUOTA_URL);
    const auth = new Headers(init?.headers).get("Authorization");
    if (auth === "Bearer ya29.account-b") {
      googleAccountBFetches += 1;
      return jsonResponse({ ...SAMPLE_PAYLOAD, remainingPercentage: 42 });
    }
    return jsonResponse(SAMPLE_PAYLOAD);
  });
  const settingsState: UsageSettingsState = {
    kind: "loaded",
    path: "/tmp/pi-usage-google-test.json",
    settings: { ...DEFAULT_USAGE_SETTINGS, claudePlanLimits: false, anthropicExtraUsage: true },
    document: { claudePlanLimits: false, anthropicExtraUsage: true },
  };
  const settingsRuntime: UsageSettingsRuntime = {
    get: () => structuredClone(settingsState),
    reload: async () => structuredClone(settingsState),
    update: async () => structuredClone(settingsState),
    updateSelectedTarget: async () => structuredClone(settingsState),
    flush: async () => undefined,
  };
  const anthropicGrant = {
    type: "oauth" as const,
    access: "sk-ant-oat01-synthetic-token",
    refresh: "synthetic-refresh",
    expires: Date.now() + 3_600_000,
  };
  const mock = createMockPi();
  usageExtension(mock.pi, {
    settingsRuntime,
    credentialReader: (providerId) => (providerId === "anthropic" ? anthropicGrant : googleGrant(googleToken)),
  });
  const command = mock.commands.get("usage");
  assert.ok(command);

  const titles: string[] = [];
  const selections = ["View all configured providers…", "Close"];
  const { ctx } = createMockContext({
    mode: "rpc",
    hasUI: true,
    model: anthropicModel,
    select: async (title: string) => {
      titles.push(title);
      return selections.shift();
    },
    modelRegistry: {
      getApiKeyAndHeaders: async (model: { provider: string }) => {
        if (model.provider === "anthropic") return { ok: true, apiKey: "sk-ant-oat01-synthetic-token" };
        return { ok: true, apiKey: googleToken };
      },
      getProviderAuth: async (provider: string) => {
        if (provider === "anthropic") {
          if (anthropicFetches >= 2) {
            anthropicAuthReadsAfterViewAllFetch += 1;
            // Calls 1-3: settled; 4-5: revalidateCurrent; 6-7: gated; 8: confirmForPublication(anthropic).
            if (anthropicAuthReadsAfterViewAllFetch === 8 && !rotatedDuringSiblingConfirm) {
              siblingConfirmPending = true;
              await Promise.resolve();
              await Promise.resolve();
              rotatedDuringSiblingConfirm = true;
              googleToken = "ya29.account-b";
              siblingConfirmPending = false;
            }
          }
          return { auth: { apiKey: "sk-ant-oat01-synthetic-token" }, source: "OAuth" };
        }
        if (siblingConfirmPending) googleReadDuringSiblingConfirm = true;
        return { auth: { apiKey: googleToken }, source: "OAuth" };
      },
      getProviderAuthStatus: (provider: string) => ({
        configured: provider === "anthropic" || provider === "google-ai-ultra",
        source: "OAuth",
      }),
      getProviderDisplayName: (provider: string) => (provider === "google-ai-ultra" ? "Google AI Ultra" : provider),
      getAvailable: () => [anthropicModel, GOOGLE_MODEL],
      getAll: () => [anthropicModel, GOOGLE_MODEL],
    },
  });

  try {
    for (const handler of mock.events.get("session_start") ?? []) {
      await handler({}, ctx);
    }
    await vi.waitFor(() => assert.equal(anthropicFetches, 1));
    await command.handler("", ctx);
    assert.equal(anthropicAuthReadsAfterViewAllFetch, 8);
    assert.equal(rotatedDuringSiblingConfirm, true);
    assert.equal(googleReadDuringSiblingConfirm, false);
    assert.equal(googleAccountBFetches, 0);
    const finalTitle = titles.at(-1) ?? "";
    assert.doesNotMatch(finalTitle, /98% left/);
    assert.doesNotMatch(finalTitle, /42% left/);
    assert.match(finalTitle, /The account changed while checking usage\. Refresh to try again\./);
    assert.match(finalTitle, /\$12\.00/);
  } finally {
    for (const handler of mock.events.get("session_shutdown") ?? []) {
      await handler({}, ctx);
    }
    fetchMock.mockRestore();
  }
});

test("cancelling View all cannot validate the previous configured Google quota with the new account", async () => {
  const runtime = await usageApiRuntime({ mode: "tui", model: GOOGLE_MODEL, source: "OAuth" });
  const tui = createTuiHarness({ width: 120, rows: 40 });
  const screens: string[] = [];
  let token = "ya29.menu-a";
  let googleFetches = 0;
  let cancelled = false;
  try {
    Object.assign(runtime.currentModel, openRouterModel);
    runtime.key(token);
    runtime.readCredential.mockImplementation(() => googleGrant(token));
    runtime.onFetch(async (url) => {
      if (url !== QUOTA_URL) return routerResponse();
      googleFetches++;
      return Response.json({ remainingPercentage: googleFetches === 1 ? 98 : 42 });
    });
    const custom: typeof tui.custom = async (factory, options) => {
      const running = tui.custom(factory, options);
      await tui.waitForOpen();
      const frame = tui.render().join("\n");
      if (frame.includes("Provider usage")) {
        screens.push(frame);
        if (screens.length === 1) {
          tui.press("tui.select.down");
          tui.press("tui.select.down");
          tui.press("tui.select.confirm");
        } else if (screens.length === 2) {
          token = "ya29.menu-b";
          runtime.key(token);
          tui.press("tui.select.down");
          tui.press("tui.select.confirm");
        } else tui.press("ctrl+c");
      } else if (frame.includes("Select a configured provider")) {
        tui.press("tui.select.confirm");
      } else if (screens.length === 2 && frame.includes("Revalidating current usage")) {
        tui.press("ctrl+c");
        cancelled = true;
      }
      return running;
    };
    Object.assign(runtime.ctx.ui, { custom });
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    assert.equal(cancelled, true);
    assert.equal(googleFetches, 2);
    assert.match(screens[1] ?? "", /98% left/u);
    assert.doesNotMatch(screens.at(-1) ?? "", /98% left|42% left/u);
    assert.match(screens.at(-1) ?? "", /account changed/u);
  } finally {
    tui.dispose();
    await runtime.close();
  }
});

test("viewing another provider publishes the revalidated Google status", async () => {
  const runtime = await usageApiRuntime({ mode: "rpc", model: openRouterModel, source: "OAuth" });
  let token = "ya29.current-a";
  const statuses: Array<string | undefined> = [];
  const selections = ["View another configured provider…", "openrouter", "Close"];
  try {
    Object.assign(runtime.currentModel, GOOGLE_MODEL);
    runtime.key(token);
    runtime.readCredential.mockImplementation(() => googleGrant(token));
    runtime.onFetch(async (url) => {
      if (url === QUOTA_URL) return Response.json({ remainingPercentage: token === "ya29.current-a" ? 98 : 42 });
      token = "ya29.current-b";
      runtime.key(token);
      return routerResponse();
    });
    runtime.ctx.ui.select = async () => {
      statuses.push(runtime.context.statuses.get("usage"));
      return selections.shift();
    };
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    assert.equal(statuses[0], "google quota:98%");
    assert.equal(statuses.at(-1), "google quota:42%");
    assert.equal(runtime.context.statuses.get("usage"), "google quota:42%");
  } finally {
    await runtime.close();
  }
});

for (const change of ["active grant", "runtime selection", "other grant expiry", "other grant removal"] as const) {
  test(`Google AI Ultra API checks the selected account after cache notification: ${change}`, async () => {
    const runtime = await usageApiRuntime({ model: GOOGLE_MODEL, source: "OAuth" });
    const active = googleGrant("ya29.api-active");
    const other = googleGrant("ya29.api-other");
    try {
      runtime.key(active.access);
      runtime.readCredential.mockReturnValue(other);
      runtime.pi.events.on("oauth:credential-source:v1", (value) => {
        const request = value as { provider: string; offer: (credential: unknown) => void };
        if (request.provider === GOOGLE_MODEL.provider) request.offer(active);
      });
      runtime.onFetch(async () => Response.json({ remainingPercentage: 98 }));
      runtime.pi.events.on("usage:changed:v1", (value) => {
        if ((value as { reason: string }).reason !== "updated") return;
        if (change === "other grant expiry") other.expires = Date.now() - 1;
        else if (change === "other grant removal") runtime.readCredential.mockReturnValue(undefined);
        else {
          runtime.key(other.access);
          if (change === "active grant") active.access = other.access;
        }
      });

      const result = await runtime.query({ refresh: true });
      assert.equal(runtime.fetches.length, 1);
      assert.equal(runtime.changes[0]?.reason, "updated");
      if (change === "other grant expiry" || change === "other grant removal") {
        assert.equal(result.status, "ready");
        assert.equal(runtime.changes.length, 1);
      } else {
        assert.deepEqual(result, { status: "unavailable", providerId: GOOGLE_MODEL.provider, reason: "stale-context" });
        assert.equal(runtime.changes.at(-1)?.reason, "invalidated");
      }
    } finally {
      await runtime.close();
    }
  });
}

test.each(["synchronous", "queued"])(
  "a %s selection during final Google grant collection invalidates the API result",
  async (timing) => {
    const grant = googleGrant("ya29.selection");
    const runtime = await usageApiRuntime({ model: GOOGLE_MODEL, source: "OAuth", credential: grant });
    try {
      runtime.key(grant.access);
      runtime.onFetch(async () => Response.json({ remainingPercentage: 98 }));
      runtime.pi.events.on("usage:changed:v1", (value) => {
        if ((value as { reason: string }).reason !== "updated") return;
        runtime.readCredential.mockReturnValueOnce(grant).mockImplementationOnce(() => {
          const session = runtime.ctx.sessionManager;
          const select = () =>
            runtime.pi.events.emit("accounts:selection-committed:v1", {
              session,
              sessionId: session.getSessionId(),
              providerId: GOOGLE_MODEL.provider,
            });
          if (timing === "queued") queueMicrotask(select);
          else select();
          return grant;
        });
      });

      const result = await runtime.query({ refresh: true });
      assert.deepEqual(
        runtime.changes.map((event) => event.reason),
        ["updated", "invalidated"],
      );
      assert.deepEqual(result, { status: "unavailable", providerId: GOOGLE_MODEL.provider, reason: "stale-context" });
    } finally {
      await runtime.close();
    }
  },
);

test("Google API revalidates runtime selection after another provider expires on cache lookup", async () => {
  const grant = googleGrant("ya29.sweep-a");
  const other = googleGrant("ya29.sweep-b");
  const runtime = await usageApiRuntime({ model: GOOGLE_MODEL, source: "OAuth", credential: other });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    Object.assign(runtime.currentModel, openRouterModel);
    runtime.onFetch(async (url) => (url === QUOTA_URL ? Response.json({ remainingPercentage: 98 }) : routerResponse()));
    runtime.pi.events.on("oauth:credential-source:v1", (value) => {
      const request = value as { provider: string; offer: (credential: unknown) => void };
      if (request.provider === GOOGLE_MODEL.provider) request.offer(grant);
    });
    const router = await runtime.query({ providerId: "openrouter", refresh: true });
    assert.equal(router.status, "ready");
    vi.setSystemTime(router.expiresAt - 100);
    runtime.key(grant.access);
    runtime.pi.events.on("usage:changed:v1", (value) => {
      const { providerId, reason } = value as { providerId: string; reason: string };
      if (providerId === GOOGLE_MODEL.provider && reason === "updated") vi.setSystemTime(router.expiresAt + 100);
      if (providerId === "openrouter" && reason === "invalidated") runtime.key(other.access);
    });

    const result = await runtime.query({ refresh: true });
    assert.deepEqual(
      runtime.changes.slice(1, 3).map((event) => [event.providerId, event.reason]),
      [
        [GOOGLE_MODEL.provider, "updated"],
        ["openrouter", "invalidated"],
      ],
    );
    assert.deepEqual(result, { status: "unavailable", providerId: GOOGLE_MODEL.provider, reason: "stale-context" });
    assert.equal(runtime.changes.at(-1)?.providerId, GOOGLE_MODEL.provider);
    assert.equal(runtime.changes.at(-1)?.reason, "invalidated");
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test.each(["silent switch", "newer report"])(
  "Google countdown invalidation respects cache ownership: %s",
  async (scenario) => {
    const grant = googleGrant("ya29.countdown-a");
    const runtime = await usageApiRuntime({ mode: "rpc", model: GOOGLE_MODEL, source: "OAuth", credential: grant });
    vi.useFakeTimers();
    try {
      Object.assign(runtime.currentModel, GOOGLE_MODEL);
      runtime.key(grant.access);
      runtime.onFetch(async () =>
        Response.json({
          remainingPercentage: 98,
          resetTime: new Date(Date.now() + 120_000).toISOString(),
        }),
      );
      await runtime.emit("turn_start");
      await vi.waitFor(() => assert.match(runtime.context.statuses.get("usage") ?? "", /^google 98%/u));
      assert.equal((await runtime.query({ refresh: true })).status, "ready");
      if (scenario === "newer report") {
        runtime.readCredential.mockReturnValue({ ...grant, refresh: "new-refresh" });
        assert.equal((await runtime.query({ refresh: true })).status, "ready");
      } else {
        const replacement = googleGrant("ya29.countdown-b");
        runtime.key(replacement.access);
        runtime.readCredential.mockReturnValue(replacement);
      }
      runtime.changes.length = 0;
      await vi.advanceTimersByTimeAsync(120_000);
      assert.equal(runtime.context.statuses.get("usage"), undefined);
      assert.deepEqual(
        runtime.changes.map((event) => [event.providerId, event.reason]),
        scenario === "newer report" ? [] : [[GOOGLE_MODEL.provider, "invalidated"]],
      );
    } finally {
      vi.useRealTimers();
      await runtime.close();
    }
  },
);

test("Google countdown discards a runtime switch detected by an API refresh while both grants remain valid", async () => {
  const active = googleGrant("ya29.timer-active");
  const other = googleGrant("ya29.timer-other");
  const runtime = await usageApiRuntime({ mode: "rpc", model: GOOGLE_MODEL, source: "OAuth", credential: other });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, GOOGLE_MODEL);
    runtime.key(active.access);
    runtime.pi.events.on("oauth:credential-source:v1", (value) => {
      const request = value as { provider: string; offer: (credential: unknown) => void };
      if (request.provider === GOOGLE_MODEL.provider) request.offer(active);
    });
    runtime.onFetch(async () =>
      Response.json({ remainingPercentage: 98, resetTime: new Date(Date.now() + 120_000).toISOString() }),
    );
    await runtime.emit("turn_start");
    await vi.waitFor(() => assert.match(runtime.context.statuses.get("usage") ?? "", /^google 98%/u));
    runtime.pi.events.on("usage:changed:v1", (event) => {
      if ((event as { reason: string }).reason === "updated") runtime.key(other.access);
    });
    assert.deepEqual(await runtime.query({ refresh: true }), {
      status: "unavailable",
      providerId: GOOGLE_MODEL.provider,
      reason: "stale-context",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    assert.equal(runtime.context.statuses.get("usage"), undefined);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("Google AI Ultra retries a changed account once and preserves unchanged failures", async () => {
  for (const scenario of ["rotated", "unchanged", "rotated-twice", "rotated-twice-503"] as const) {
    let googleToken = `ya29.${scenario}-account-a`;
    let calls = 0;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      calls += 1;
      const auth = new Headers(init?.headers).get("Authorization");
      assert.equal(auth, `Bearer ${googleToken}`);
      if (calls === 1 && scenario !== "unchanged") googleToken = `ya29.${scenario}-account-b`;
      if (calls === 2 && scenario.startsWith("rotated-twice")) googleToken = `ya29.${scenario}-account-c`;
      if ((calls === 1 && scenario !== "rotated-twice") || scenario === "rotated-twice-503") {
        return new Response("upstream failure", { status: 503 });
      }
      return jsonResponse(SAMPLE_PAYLOAD);
    });
    const mock = createMockPi();
    usageExtension(mock.pi, { credentialReader: () => googleGrant(googleToken) });
    const { ctx, statuses } = createMockContext({
      mode: "rpc",
      hasUI: true,
      model: GOOGLE_MODEL,
      modelRegistry: {
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: googleToken }),
        getProviderAuth: async () => ({ auth: { apiKey: googleToken }, source: "OAuth" }),
        getAvailable: () => [GOOGLE_MODEL],
        getAll: () => [GOOGLE_MODEL],
      },
    });

    try {
      for (const handler of mock.events.get("session_start") ?? []) {
        await handler({}, ctx);
      }
      if (scenario === "rotated") {
        await vi.waitFor(() => assert.match(statuses.get("usage") ?? "", /^google (?:quota:)?98%/));
        assert.equal(calls, 2);
      } else if (scenario.startsWith("rotated-twice")) {
        await vi.waitFor(() => assert.match(statuses.get("usage") ?? "", /^usage err: .*credential changed/u));
        assert.equal(calls, 2);
      } else {
        await vi.waitFor(() => assert.match(statuses.get("usage") ?? "", /^usage err: .*503/));
        assert.equal(calls, 1);
      }
    } finally {
      for (const handler of mock.events.get("session_shutdown") ?? []) {
        await handler({}, ctx);
      }
      fetchMock.mockRestore();
    }
  }
});
