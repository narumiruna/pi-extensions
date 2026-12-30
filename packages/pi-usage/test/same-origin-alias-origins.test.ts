import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { adapterForProvider, fetchProviderJson, resolveUsageAdapter, resolveUsageAuth } from "../src/query.js";
import type { PiModel, UsageProviderAdapter } from "../src/types.js";

const aliasId = "synthetic-team-provider";
const access = "synthetic-access";
const grant = {
  type: "oauth" as const,
  access,
  refresh: "synthetic-refresh",
  expires: 2_000_000_000_000,
  clientId: "synthetic-client",
  scopes: ["chatgpt.tokens.use.direct"],
};

function harness(modelBaseUrl: string, providerBaseUrl?: string, providerId = aliasId) {
  const model: PiModel = {
    id: "synthetic-model",
    name: "Synthetic model",
    provider: providerId,
    api: "openai-completions",
    baseUrl: modelBaseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1_000,
    maxTokens: 100,
  };
  const state = { provider: providerBaseUrl === undefined ? undefined : { baseUrl: providerBaseUrl } };
  const registry = {
    getProvider: vi.fn(() => state.provider),
    getAvailable: () => [model],
    getAll: () => [model],
    getApiKeyAndHeaders: vi.fn(
      async (): Promise<{ ok: true; apiKey?: string; baseUrl?: string }> => ({
        ok: true,
        apiKey: access,
      }),
    ),
    getProviderAuth: vi.fn(
      async (): Promise<{ auth: { apiKey: string; baseUrl?: string }; source: string }> => ({
        auth: { apiKey: access },
        source: "OAuth",
      }),
    ),
  };
  const { ctx } = createMockContext({ model, modelRegistry: registry });
  return { ctx, registry, state };
}

function adapter(id: string): UsageProviderAdapter {
  const result = adapterForProvider(id);
  assert.ok(result);
  return result;
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network request")));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test.each([
  ["baseten", "https://api.baseten.co/v1", "https://inference.baseten.co/v1"],
  ["baseten", "https://inference.baseten.co/v1", "https://api.baseten.co/v1"],
  ["baseten", "https://inference.baseten.co/v1", "https://inference.baseten.co/v1"],
  ["minimax-cn", "https://api.minimax.cn/v1", "https://api.minimax.cn/v1"],
  ["github-copilot", "https://api.individual.githubcopilot.com", "https://api.individual.githubcopilot.com"],
  [
    "google-ai-ultra",
    "https://generativelanguage.googleapis.com/v1beta",
    "https://generativelanguage.googleapis.com/v1beta",
  ],
  ["xai", "https://api.x.ai/v1", "https://api.x.ai/v1"],
  ["zai", "https://api.z.ai/v1", undefined],
  ["zai", "https://api.z.ai/v1", "http://api.z.ai/v1"],
  ["zai", "https://api.z.ai/v1", "https://api.z.ai:8443/v1"],
] as const)("%s does not infer an alias with model %s and registration %s", async (id, modelUrl, registeredUrl) => {
  const h = harness(modelUrl, registeredUrl);
  const usageAdapter = adapter(id);
  assert.equal(resolveUsageAdapter(h.ctx, aliasId), undefined);
  await assert.rejects(
    resolveUsageAuth(h.ctx, usageAdapter, undefined, undefined, undefined, undefined, { providerId: aliasId }),
    /official credential destination origin/u,
  );
  assert.equal(h.registry.getApiKeyAndHeaders.mock.calls.length, 0);
  assert.equal(h.registry.getProviderAuth.mock.calls.length, 0);
  assert.equal(vi.mocked(fetch).mock.calls.length, 0);
});

test("adapter lookup keeps built-ins first and never infers an unselected alias", () => {
  const h = harness("https://api.z.ai/v1", "https://api.z.ai/v1", "baseten");
  assert.equal(resolveUsageAdapter(h.ctx, "baseten"), adapter("baseten"));
  assert.equal(resolveUsageAdapter(h.ctx, "xai"), adapter("xai"));
  assert.equal(resolveUsageAdapter(h.ctx, aliasId), undefined);
  assert.equal(h.registry.getProvider.mock.calls.length, 0);
});

test("the built-in Baseten path still resolves credentials for its inference origin", async () => {
  const url = "https://inference.baseten.co/v1";
  const h = harness(url, url, "baseten");
  const auth = await resolveUsageAuth(h.ctx, adapter("baseten"));
  assert.ok(auth);
  assert.equal(auth.effectiveBaseUrl, url);
  assert.equal(auth.sameOriginAlias, undefined);
});

test("Z.AI aliases compare HTTPS origins, not base URL paths", async () => {
  const h = harness("https://API.Z.AI:443/api/coding/paas/v4", "https://api.z.ai/api/paas/v4");
  const zai = adapter("zai");
  assert.equal(resolveUsageAdapter(h.ctx, aliasId), zai);
  const auth = await resolveUsageAuth(h.ctx, zai, undefined, undefined, undefined, undefined, { providerId: aliasId });
  assert.equal(auth?.sameOriginAlias?.destinationOrigin, "https://api.z.ai");
});

test("native OpenAI alias authentication is local and does not authorize credential transport", async () => {
  const url = "https://api.openai.com/v1";
  const h = harness(url, url);
  const openai = adapter("openai");
  assert.equal(resolveUsageAdapter(h.ctx, aliasId), openai);
  const auth = await resolveUsageAuth(h.ctx, openai, undefined, () => grant, undefined, undefined, {
    providerId: aliasId,
  });
  assert.ok(auth?.sameOriginAlias);
  assert.equal(auth.sameOriginAlias.destinationOrigin, undefined);
  await assert.rejects(
    fetchProviderJson(url, auth, new AbortController().signal, 1_000, "Synthetic usage"),
    /verified alias credential destination/u,
  );
  assert.equal(vi.mocked(fetch).mock.calls.length, 0);
});

test.each(["provider auth", "model auth"])(
  "alias resolution rejects a different official origin in %s",
  async (phase) => {
    const h = harness("https://api.baseten.co/v1", "https://api.baseten.co/v1");
    const baseUrl = "https://inference.baseten.co/v1";
    if (phase === "provider auth")
      h.registry.getProviderAuth.mockResolvedValue({ auth: { baseUrl, apiKey: access }, source: "OAuth" });
    else h.registry.getApiKeyAndHeaders.mockResolvedValue({ ok: true, baseUrl });
    await assert.rejects(
      resolveUsageAuth(h.ctx, adapter("baseten"), undefined, undefined, undefined, undefined, { providerId: aliasId }),
      /official usage endpoint/u,
    );
    assert.equal(vi.mocked(fetch).mock.calls.length, 0);
  },
);

test.each(["readiness", "model auth", "provider auth", "credential discovery"])(
  "alias resolution stops when registration changes during %s",
  async (phase) => {
    const h = harness("https://api.openai.com/v1", "https://api.openai.com/v1");
    const changeRegistration = () => {
      h.state.provider = { baseUrl: "https://proxy.example.test/v1" };
    };
    h.registry.getProviderAuth.mockImplementation(async () => {
      await Promise.resolve();
      if (phase === "provider auth") changeRegistration();
      return { auth: { apiKey: access }, source: "OAuth" };
    });
    h.registry.getApiKeyAndHeaders.mockImplementation(async () => {
      await Promise.resolve();
      if (phase === "model auth") changeRegistration();
      return { ok: true, apiKey: access };
    });
    const readCandidates = Object.assign(
      async () => {
        await Promise.resolve();
        if (phase === "credential discovery") changeRegistration();
        return { ok: true as const, candidates: [grant] };
      },
      {
        async waitUntilReady() {
          await Promise.resolve();
          if (phase === "readiness") changeRegistration();
          return true;
        },
      },
    );
    await assert.rejects(
      resolveUsageAuth(h.ctx, adapter("openai"), undefined, undefined, readCandidates, undefined, {
        providerId: aliasId,
      }),
      { name: "AbortError" },
    );
    assert.equal(vi.mocked(fetch).mock.calls.length, 0);
  },
);

test("an OpenRouter alias sends the current credential after provider auth rotates", async () => {
  const baseUrl = "https://openrouter.ai/api/v1";
  const h = harness(baseUrl, baseUrl);
  const openrouter = adapter("openrouter");
  const rotated = "synthetic-rotated-access";
  let activeKey = access;
  h.registry.getApiKeyAndHeaders.mockImplementation(async () => ({ ok: true, apiKey: activeKey }));
  h.registry.getProviderAuth.mockImplementation(async () => {
    await Promise.resolve();
    activeKey = rotated;
    return { auth: { apiKey: activeKey }, source: "OAuth" };
  });
  const resolve = () =>
    resolveUsageAuth(h.ctx, openrouter, undefined, undefined, undefined, undefined, { providerId: aliasId });
  const auth = await resolve();
  assert.ok(auth);
  const authorization = `Bearer ${rotated}`;
  assert.equal(auth.apiKey, rotated);
  assert.equal(auth.auth?.apiKey, rotated);
  assert.deepEqual(auth.headers, { Authorization: authorization });
  assert.equal(auth.fingerprint, (await resolve())?.fingerprint);

  const fetchMock = vi.mocked(fetch);
  fetchMock.mockResolvedValueOnce(Response.json({ data: { usage: 0 } }));
  await openrouter.query(auth, new AbortController().signal, 1_000);
  assert.equal(fetchMock.mock.calls.length, 1);
  assert.equal(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization"), authorization);
});

test("alias transport checks its destination, refuses redirects, and rechecks registration", async () => {
  const h = harness("https://openrouter.ai/api/v1", "https://openrouter.ai/api/v1");
  const auth = await resolveUsageAuth(h.ctx, adapter("openrouter"), undefined, undefined, undefined, undefined, {
    providerId: aliasId,
  });
  assert.ok(auth);
  const request = (url: string) =>
    fetchProviderJson(url, auth, new AbortController().signal, 1_000, "Synthetic usage", { redirect: "follow" });
  const fetchMock = vi.mocked(fetch);
  await assert.rejects(request("https://other.example.test/usage"), /verified alias credential destination/u);
  assert.equal(fetchMock.mock.calls.length, 0);

  fetchMock.mockResolvedValueOnce(Response.json({}));
  const url = "https://openrouter.ai/api/v1/key";
  await request(url);
  assert.equal(fetchMock.mock.calls[0]?.[1]?.redirect, "error");

  fetchMock.mockClear();
  h.state.provider = undefined;
  await assert.rejects(request(url), { name: "AbortError" });
  assert.equal(fetchMock.mock.calls.length, 0);
});
