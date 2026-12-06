import assert from "node:assert/strict";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { queryProviderUsage, resolveUsageAuth, SUPPORTED_ADAPTERS } from "../src/query.js";
import type { PiModel } from "../src/types.js";
import usageExtension from "../src/usage.js";
import type { UsageCapabilitiesRequestV1, UsageCapabilitiesResultV1 } from "../src/usage-api-types.js";
import { queryUsage, type UsageChangedV1 } from "./fixtures/usage-client.js";

const adapterId = "zai-coding-cn";
const aliasId = "team:zai-coding-cn";
const origin = "https://open.bigmodel.cn";
const baseUrl = `${origin}/api/coding/paas/v4`;
const builtinKey = "synthetic-builtin-account-key";
const aliasKey = "synthetic-selected-account-key";
const rotatedAliasKey = "synthetic-rotated-key";
const quotaUrl = `${origin}/api/monitor/usage/quota/limit`;
const quota = {
  code: 200,
  success: true,
  data: {
    limits: [
      { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 13 },
      { type: "TOKENS_LIMIT", unit: 6, percentage: 24 },
    ],
  },
};

type ProviderAuth = {
  auth: { apiKey?: string; headers?: Record<string, string | null>; baseUrl?: string };
  source?: string;
  env?: Record<string, string>;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function aliasModel(overrides: Partial<PiModel> = {}): PiModel {
  return {
    id: "glm-5.4",
    name: "GLM 5.4",
    provider: aliasId,
    api: "openai-completions",
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 128_000,
    ...overrides,
  };
}

function harness(
  options: { model?: PiModel; providerBaseUrl?: string; auth?: ProviderAuth | undefined; mode?: "rpc" | "tui" } = {},
) {
  const model = options.model ?? aliasModel();
  const builtinModel = aliasModel({ provider: adapterId, id: "glm-5.4-built-in" });
  const state: {
    selected: PiModel | undefined;
    provider: { baseUrl?: string } | undefined;
    auth: ProviderAuth | undefined;
  } = {
    selected: model,
    provider: { baseUrl: options.providerBaseUrl ?? baseUrl },
    auth: options.auth !== undefined ? options.auth : { auth: { apiKey: aliasKey }, source: "synthetic provider" },
  };
  const registry = {
    find: vi.fn((provider: string, id: string) =>
      provider === model.provider && id === model.id ? state.selected : undefined,
    ),
    getProvider: vi.fn((provider: string) =>
      provider === aliasId ? state.provider : provider === adapterId ? { baseUrl } : undefined,
    ),
    getProviderAuth: vi.fn(async (provider: string): Promise<ProviderAuth | undefined> => {
      if (provider === aliasId) return state.auth;
      if (provider === adapterId) return { auth: { apiKey: builtinKey }, source: "synthetic builtin" };
      return undefined;
    }),
    getApiKeyAndHeaders: vi.fn(async (candidate: PiModel) => {
      const key = candidate.provider === aliasId ? (state.auth?.auth.apiKey ?? aliasKey) : builtinKey;
      return { ok: true as const, apiKey: key, headers: { Authorization: `Bearer ${key}` } };
    }),
    getAvailable: (): PiModel[] => [],
    getAll: (): PiModel[] => [model, builtinModel],
    getProviderAuthStatus: (provider: string) => ({
      configured: provider === aliasId || provider === adapterId,
      source: "synthetic",
      label: "synthetic",
    }),
    getProviderDisplayName: (provider: string) => (provider === aliasId ? "Team Z.AI" : provider),
  };
  const panels: string[] = [];
  const context = createMockContext({
    mode: options.mode ?? "rpc",
    model,
    modelRegistry: registry,
    select: async (title: string) => {
      panels.push(title);
      return "Close";
    },
  });
  Object.defineProperty(context.ctx, "model", { get: () => state.selected });
  const ctx = context.ctx as ExtensionContext;
  const adapter = SUPPORTED_ADAPTERS.find((candidate) => candidate.id === adapterId);
  assert.ok(adapter);
  return { ...context, ctx, state, model, builtinModel, registry, adapter, panels };
}

type QuotaRequest = { url: string; authorization: string | null };

function mockQuota(waitForResponse?: (request: QuotaRequest) => Promise<void> | undefined) {
  const requests: QuotaRequest[] = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get("Authorization");
    const request = { url, authorization };
    requests.push(request);
    const pendingResponse = waitForResponse?.(request);
    if (pendingResponse) await pendingResponse;
    const percentage = authorization === builtinKey ? 50 : authorization === rotatedAliasKey ? 33 : undefined;
    const limits = quota.data.limits.map((limit) =>
      limit.unit === 3 && percentage !== undefined ? { ...limit, percentage } : limit,
    );
    return Response.json(
      url.endsWith("/subscription/list") ? { code: 200, success: true, data: [] } : { ...quota, data: { limits } },
    );
  });
  return { requests, fetch };
}

async function shutdownMockPi(mock: ReturnType<typeof createMockPi>, ctx: ExtensionContext) {
  for (const handler of mock.events.get("session_shutdown") ?? []) await handler({}, ctx);
}

test("a same-origin alias resolves the selected account and reports the adapter's official endpoints", async () => {
  const h = harness();
  const { requests } = mockQuota();
  const auth = await resolveUsageAuth(h.ctx, h.adapter, undefined, undefined, undefined, undefined, {
    providerId: aliasId,
  });
  assert.ok(auth);
  assert.equal(auth.apiKey, aliasKey);
  assert.deepEqual(auth.headers, { Authorization: `Bearer ${aliasKey}` });
  assert.equal(auth.effectiveBaseUrl, baseUrl);
  assert.ok(auth.secrets.includes(aliasKey));
  assert.ok(!auth.secrets.includes(builtinKey));
  const report = await queryProviderUsage(h.adapter, auth, new AbortController().signal, 1_000, async () => {});
  assert.equal(report.providerId, adapterId);
  assert.equal(report.buckets.find((bucket) => bucket.id === "five-hour")?.remaining, 87);
  assert.deepEqual(requests, [
    { url: quotaUrl, authorization: aliasKey },
    { url: `${origin}/api/biz/subscription/list`, authorization: aliasKey },
  ]);
});

test("the alias /usage menu reports the selected provider's account under the selected display name", async () => {
  const h = harness();
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { requests } = mockQuota();
  try {
    const command = mock.commands.get("usage");
    assert.ok(command);
    await command.handler("", h.ctx);
    assert.ok(requests.length >= 2);
    assert.ok(requests.every((request) => request.authorization === aliasKey));
    const panel = h.panels.join("\n");
    assert.match(panel, /Team Z\.AI/);
    assert.match(panel, /87% left/);
    assert.doesNotMatch(panel, new RegExp(builtinKey));
  } finally {
    await shutdownMockPi(mock, h.ctx);
  }
});

test.each(["https://proxy.example.test/v1", "http://open.bigmodel.cn/api/coding/paas/v4", "not a url", ""])(
  "an alias model with non-official base URL %s stays fail-closed",
  async (modelBaseUrl) => {
    const h = harness({ model: aliasModel({ baseUrl: modelBaseUrl }) });
    const { fetch } = mockQuota();
    await assert.rejects(
      () => resolveUsageAuth(h.ctx, h.adapter, undefined, undefined, undefined, undefined, { providerId: aliasId }),
      /official|origin/iu,
    );
    assert.equal(fetch.mock.calls.length, 0);
    assert.equal(h.registry.getProviderAuth.mock.calls.length, 0);
    assert.equal(h.registry.getApiKeyAndHeaders.mock.calls.length, 0);
  },
);

test.each(["https://proxy.example.test/v1", ""])(
  "the extension treats a proxy-registered alias id %s as unsupported without querying",
  async (providerBaseUrl) => {
    const h = harness({ providerBaseUrl });
    const { fetch } = mockQuota();
    const mock = createMockPi();
    usageExtension(mock.pi, { credentialReader: () => undefined });
    try {
      const command = mock.commands.get("usage");
      assert.ok(command);
      await command.handler("", h.ctx);
      assert.equal(fetch.mock.calls.length, 0);
      assert.equal(h.registry.getProviderAuth.mock.calls.length, 0);
      const panel = h.panels.join("\n");
      assert.match(panel, /not supported/iu);
      assert.doesNotMatch(panel, /87% left/);
    } finally {
      await shutdownMockPi(mock, h.ctx);
    }
  },
);

test("an alias whose provider registration is a proxy origin stays fail-closed", async () => {
  const h = harness({ providerBaseUrl: "https://proxy.example.test/v1" });
  const { fetch } = mockQuota();
  await assert.rejects(
    () => resolveUsageAuth(h.ctx, h.adapter, undefined, undefined, undefined, undefined, { providerId: aliasId }),
    /official|origin/iu,
  );
  assert.equal(fetch.mock.calls.length, 0);
  assert.equal(h.registry.getProviderAuth.mock.calls.length, 0);
});

test("an alias whose resolved provider auth is proxy-resolved stays fail-closed", async () => {
  const h = harness();
  assert.ok(h.state.auth);
  h.state.auth.auth.baseUrl = "https://proxy.example.test/v1";
  const { fetch } = mockQuota();
  await assert.rejects(
    () => resolveUsageAuth(h.ctx, h.adapter, undefined, undefined, undefined, undefined, { providerId: aliasId }),
    /proxy-resolved.*official/iu,
  );
  assert.equal(fetch.mock.calls.length, 0);
});

test("a configured adapter entry keeps resolving the adapter id's own account", async () => {
  const h = harness();
  const { requests, fetch } = mockQuota();
  const auth = await resolveUsageAuth(h.ctx, h.adapter);
  assert.ok(auth);
  assert.equal(auth.apiKey, builtinKey);
  assert.ok(auth.secrets.includes(builtinKey));
  assert.ok(!auth.secrets.includes(aliasKey));
  assert.deepEqual(
    h.registry.getProviderAuth.mock.calls.map((call) => call[0]),
    [adapterId],
  );
  assert.deepEqual(
    h.registry.getProvider.mock.calls.map((call) => call[0]),
    [adapterId],
  );
  assert.equal(fetch.mock.calls.length, 0);
  assert.equal(requests.length, 0);
});

test("alias fingerprints track the selected account's credential", async () => {
  const h = harness();
  const before = await resolveUsageAuth(h.ctx, h.adapter, undefined, undefined, undefined, undefined, {
    providerId: aliasId,
  });
  h.state.auth = { auth: { apiKey: "synthetic-rotated-key" } };
  const after = await resolveUsageAuth(h.ctx, h.adapter, undefined, undefined, undefined, undefined, {
    providerId: aliasId,
  });
  assert.ok(before?.fingerprint);
  assert.notEqual(before.fingerprint, after?.fingerprint);
  assert.equal(after?.apiKey, "synthetic-rotated-key");
});

test("rotating the selected account's credential invalidates the cached alias report and re-queries", async (t) => {
  const h = harness();
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const requests: Array<{ url: string; authorization: string | null }> = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    requests.push({ url, authorization: new Headers(init?.headers).get("Authorization") });
    return Response.json(url.endsWith("/subscription/list") ? { code: 200, success: true, data: [] } : quota);
  });
  t.onTestFinished(() => fetch.mockRestore());
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.match(h.statuses.get("usage") ?? "", /87%/));
    const initialRequests = requests.length;
    assert.ok(initialRequests >= 2);
    h.state.auth = { auth: { apiKey: "synthetic-rotated-key" } };
    for (const handler of mock.events.get("turn_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.ok(requests.length > initialRequests));
    const latest = requests.at(-1);
    assert.ok(latest);
    assert.equal(latest.authorization, "synthetic-rotated-key");
    assert.match(h.statuses.get("usage") ?? "", /87%/);
  } finally {
    await shutdownMockPi(mock, h.ctx);
  }
});

test.for([
  {
    name: "rotating a Z.AI alias credential during a status request refreshes without a lifecycle event",
    rotateTwice: false,
  },
  { name: "a second Z.AI alias credential rotation ends the status refresh without looping", rotateTwice: true },
])("$name", async ({ rotateTwice }) => {
  const h = harness();
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const releaseFirstQuota = deferred<void>();
  const { requests, fetch } = mockQuota(({ url, authorization }) => {
    if (url !== quotaUrl) return;
    if (authorization === aliasKey) return releaseFirstQuota.promise;
    if (rotateTwice && authorization === rotatedAliasKey) h.state.auth = { auth: { apiKey: "synthetic-third-key" } };
  });
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.deepEqual(requests[0], { url: quotaUrl, authorization: aliasKey }));
    assert.ok(h.state.auth);
    h.state.auth.auth.apiKey = rotatedAliasKey;
    releaseFirstQuota.resolve();

    const expectedStatus = rotateTwice ? /usage err:.*credential changed/ : /67%/;
    await vi.waitFor(() => assert.match(h.statuses.get("usage") ?? "", expectedStatus));
    assert.deepEqual(
      requests.filter(({ url }) => url === quotaUrl).map(({ authorization }) => authorization),
      [aliasKey, rotatedAliasKey],
    );
  } finally {
    releaseFirstQuota.resolve();
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

test("removing the Z.AI alias during its first status auth clears checking without a lifecycle event", async () => {
  const h = harness();
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const releaseAuth = deferred<ProviderAuth | undefined>();
  h.registry.getProviderAuth.mockImplementationOnce(() => releaseAuth.promise);
  const { requests, fetch } = mockQuota();
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.deepEqual(h.registry.getProviderAuth.mock.calls, [[aliasId]]));
    assert.equal(h.statuses.get("usage"), "checking");

    h.state.provider = undefined;
    releaseAuth.resolve(h.state.auth);

    await vi.waitFor(() => assert.equal(h.statuses.get("usage"), undefined));
    assert.deepEqual(requests, []);
  } finally {
    releaseAuth.resolve(h.state.auth);
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

test("removing the Z.AI alias after final status auth revalidation prevents stale status publication", async () => {
  const h = harness();
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { requests, fetch } = mockQuota();
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.match(h.statuses.get("usage") ?? "", /87%/));
    const requestCount = requests.length;
    const setStatus = vi.spyOn(h.ctx.ui, "setStatus");
    const getProviderAuth = h.registry.getProviderAuth.getMockImplementation();
    assert.ok(getProviderAuth);
    h.registry.getProviderAuth
      .mockImplementationOnce(getProviderAuth) // Cached report lookup.
      .mockImplementationOnce(async (provider) => {
        assert.equal(provider, aliasId);
        const auth = await getProviderAuth(provider);
        assert.ok(auth);
        return {
          ...auth,
          get source() {
            // Let this auth resolution finish its synchronous checks before unregistering.
            queueMicrotask(() => {
              h.state.provider = undefined;
            });
            return auth.source;
          },
        };
      });

    for (const handler of mock.events.get("turn_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => {
      assert.equal(h.state.provider, undefined);
      assert.notEqual(h.statuses.get("usage"), "checking");
    });
    assert.equal(h.statuses.get("usage"), undefined);
    assert.ok(!setStatus.mock.calls.some(([key, value]) => key === "usage" && /87%/.test(value ?? "")));
    assert.equal(requests.length, requestCount);
  } finally {
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

test.each(["selection replaced", "provider registration replaced"])(
  "alias quota stops when %s happens during provider auth",
  async (change) => {
    const h = harness();
    const started = deferred<void>();
    const release = deferred<ProviderAuth | undefined>();
    const originalAuth = h.state.auth;
    const originalProvider = h.state.provider;
    const originalSelected = h.state.selected;
    h.registry.getProviderAuth.mockImplementation(async (provider: string) => {
      assert.equal(provider, aliasId);
      started.resolve();
      return release.promise;
    });
    let current = true;
    const pending = resolveUsageAuth(h.ctx, h.adapter, undefined, undefined, undefined, undefined, {
      providerId: aliasId,
      checkCurrent: () => {
        const diverged =
          !current ||
          h.state.selected !== originalSelected ||
          (change === "provider registration replaced" && h.state.provider !== originalProvider);
        if (diverged) throw Object.assign(new Error("Stale selection"), { name: "AbortError" });
      },
    });
    const rejected = assert.rejects(pending, (error: unknown) => error instanceof Error && error.name === "AbortError");
    await started.promise;
    if (change === "selection replaced") h.state.selected = { ...h.model };
    if (change === "provider registration replaced") h.state.provider = { baseUrl: "https://proxy.example.test/v1" };
    current = false;
    release.resolve(originalAuth);
    await rejected;
  },
);

test("alias auth resolution keys every registry lookup by the selected provider id, never the adapter id", async () => {
  const h = harness();
  const { fetch } = mockQuota();
  const auth = await resolveUsageAuth(h.ctx, h.adapter, undefined, undefined, undefined, undefined, {
    providerId: aliasId,
  });
  assert.ok(auth);
  assert.equal(auth.apiKey, aliasKey);
  assert.deepEqual(
    h.registry.getProviderAuth.mock.calls.map((call) => call[0]),
    [aliasId],
  );
  assert.ok(h.registry.getProvider.mock.calls.length >= 1);
  assert.ok(h.registry.getProvider.mock.calls.every(([provider]) => provider === aliasId));
  for (const call of h.registry.getApiKeyAndHeaders.mock.calls) {
    assert.equal(call[0]?.provider, aliasId);
  }
  assert.ok(h.registry.getProviderAuth.mock.calls.length >= 1);
  assert.ok(!h.registry.getProviderAuth.mock.calls.some((call) => call[0] === adapterId));
  assert.equal(fetch.mock.calls.length, 0);
});

test("the read-only usage API refreshes the selected provider's alias id", async () => {
  const h = harness();
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { requests } = mockQuota();
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    const result = await queryUsage({ events: mock.eventBus }, h.ctx, { providerId: aliasId, refresh: true });
    assert.equal(result.status, "ready");
    assert.ok(result.status === "ready" && result.providerId === aliasId);
    assert.ok(result.status === "ready" && result.report.providerId === aliasId);
    assert.ok(result.status === "ready" && result.report.providerName === "Team Z.AI");
    assert.ok(requests.length >= 2);
    assert.ok(requests.every((request) => request.authorization === aliasKey));
    const unsupported = await queryUsage({ events: mock.eventBus }, h.ctx, {
      providerId: "unrelated-custom-provider",
      refresh: true,
    });
    assert.equal(unsupported.status, "unavailable");
    assert.ok(unsupported.status === "unavailable" && unsupported.reason === "unsupported");
  } finally {
    await shutdownMockPi(mock, h.ctx);
  }
});

test("removing the alias registration during publication rejects the report and clears the cache", async () => {
  const h = harness();
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { requests, fetch } = mockQuota();
  const changes: UsageChangedV1["reason"][] = [];
  let unsubscribe: (() => void) | undefined;
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    const client = { events: mock.eventBus };
    const refresh = () => queryUsage(client, h.ctx, { providerId: aliasId, refresh: true });
    assert.equal((await refresh()).status, "ready");

    const registration = h.state.provider;
    unsubscribe = mock.eventBus.on("usage:changed:v1", (value) => {
      const event = value as UsageChangedV1;
      if (event.providerId !== aliasId) return;
      changes.push(event.reason);
      if (event.reason === "updated") h.state.provider = undefined;
    });
    const result = await refresh();
    assert.deepEqual(result, { status: "unavailable", providerId: aliasId, reason: "stale-context" });
    assert.deepEqual(changes, ["updated", "invalidated"]);
    unsubscribe();
    unsubscribe = undefined;

    h.state.provider = registration;
    const beforeMenu = requests.length;
    const command = mock.commands.get("usage");
    assert.ok(command);
    await command.handler("", h.ctx);
    assert.match(h.panels.join("\n"), /87% left/);
    assert.ok(
      requests.slice(beforeMenu).some(({ url, authorization }) => url === quotaUrl && authorization === aliasKey),
    );
  } finally {
    unsubscribe?.();
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

test("an alias and its built-in provider keep their own display names even with the same credential", async () => {
  const h = harness({ auth: { auth: { apiKey: builtinKey }, source: "synthetic builtin" } });
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { fetch } = mockQuota();
  const screens: string[] = [];
  const choices = ["View all configured providers…", "Close"];
  Object.assign(h.ctx.ui, {
    select: async (title: string, options: string[]) => {
      screens.push(title);
      const choice = choices.shift() ?? "Close";
      return options.includes(choice) ? choice : undefined;
    },
  });
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    const command = mock.commands.get("usage");
    assert.ok(command);
    await command.handler("", h.ctx);
    const allView = screens[1];
    assert.ok(allView, `all-provider view did not render: ${JSON.stringify(screens)}`);
    assert.match(allView, /Team Z\.AI Usage · Current/);
    assert.match(allView, /zai-coding-cn Usage · Configured/);
    assert.doesNotMatch(allView, /zai-coding-cn Usage · Current|Team Z\.AI Usage · Configured/);
  } finally {
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

test("the /usage menu retries if the current Z.AI alias disappears after the checking task closes", async () => {
  const h = harness({ mode: "tui" });
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { requests, fetch } = mockQuota();
  const setStatus = vi.spyOn(h.ctx.ui, "setStatus");
  const tui = createTuiHarness({ width: 120, rows: 40 });
  const menuFrames: string[] = [];
  let checkingTasks = 0;
  let requestCountAtRemoval: number | undefined;
  const custom: typeof tui.custom = async (factory, options) => {
    const running = tui.custom(factory, options);
    await tui.waitForOpen();
    const frame = tui.render().join("\n");
    if (frame.includes("Provider usage")) {
      menuFrames.push(frame);
      tui.press("ctrl+c");
    }
    const result = await running;
    if (frame.includes("Checking current usage…") && ++checkingTasks === 1) {
      assert.partialDeepStrictEqual(result, {
        kind: "completed",
        value: { stable: true, outcome: { state: { status: "ready" } } },
      });
      requestCountAtRemoval = requests.length;
      h.state.provider = undefined;
    }
    return result;
  };
  Object.assign(h.ctx.ui, { custom });
  try {
    const command = mock.commands.get("usage");
    assert.ok(command);
    await command.handler("", h.ctx);
    assert.equal(checkingTasks, 2, "the menu did not retry the current usage check");
    assert.equal(requests.length, requestCountAtRemoval);
    assert.equal(menuFrames.length, 1);
    const panel = menuFrames.join("\n");
    assert.match(panel, /Team Z\.AI · Current\s+Unsupported: Usage reporting is not supported for Team Z\.AI/);
    assert.doesNotMatch(panel, /% left/);
    assert.equal(h.statuses.get("usage"), undefined);
    assert.ok(!setStatus.mock.calls.some(([key, value]) => key === "usage" && /87%/.test(value ?? "")));
  } finally {
    tui.dispose();
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

test("the first /usage frame drops Z.AI alias quota if registration disappears after the ready chip", async () => {
  const h = harness();
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { fetch } = mockQuota();
  const originalSetStatus = h.ctx.ui.setStatus.bind(h.ctx.ui);
  const setStatus = vi.spyOn(h.ctx.ui, "setStatus").mockImplementation((key, value) => {
    originalSetStatus(key, value);
    // The ready chip proves the menu accepted the refresh before the first frame.
    if (key !== "usage" || !value?.includes("87%") || !h.state.provider) return;
    assert.equal(h.panels.length, 0, "the menu already rendered before alias removal");
    h.state.provider = undefined;
  });
  try {
    const command = mock.commands.get("usage");
    assert.ok(command);
    await command.handler("", h.ctx);
    assert.equal(h.state.provider, undefined, "the ready chip did not trigger alias removal");
    const [firstFrame] = h.panels;
    assert.ok(firstFrame, "the menu did not render");
    assert.doesNotMatch(firstFrame, /% left/);
    assert.match(firstFrame, /Team Z\.AI · Current/);
    assert.match(firstFrame, /The account changed while checking usage/);
    assert.equal(h.statuses.get("usage"), undefined);
  } finally {
    setStatus.mockRestore();
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

test("all-provider usage retries to unsupported if the current Z.AI alias disappears after revalidation", async () => {
  const h = harness({ mode: "tui" });
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { requests, fetch } = mockQuota();
  const tui = createTuiHarness({ width: 120, rows: 40 });
  const menuFrames: string[] = [];
  let revalidationTasks = 0;
  let requestCountAtRemoval: number | undefined;
  const custom: typeof tui.custom = async (factory, options) => {
    const running = tui.custom(factory, options);
    await tui.waitForOpen();
    const frame = tui.render().join("\n");
    if (frame.includes("Provider usage")) {
      menuFrames.push(frame);
      if (menuFrames.length === 1) {
        assert.match(h.statuses.get("usage") ?? "", /87%/);
        for (let row = 0; row < 3; row++) tui.press("tui.select.down");
        tui.press("tui.select.confirm");
      } else {
        tui.press("ctrl+c");
      }
    }
    const result = await running;
    if (frame.includes("Revalidating current usage…") && ++revalidationTasks === 1) {
      // Let revalidation succeed, then unregister before the menu can publish its result.
      assert.partialDeepStrictEqual(result, {
        kind: "completed",
        value: { stable: true, outcome: { state: { status: "ready" } } },
      });
      requestCountAtRemoval = requests.length;
      h.state.provider = undefined;
    }
    return result;
  };
  Object.assign(h.ctx.ui, { custom });
  try {
    const command = mock.commands.get("usage");
    assert.ok(command);
    await command.handler("", h.ctx);
    assert.equal(revalidationTasks, 2, "the menu did not retry current usage revalidation");
    assert.ok(!requests.slice(requestCountAtRemoval).some(({ authorization }) => authorization === aliasKey));
    assert.equal(menuFrames.length, 2);
    const [initial, allView] = menuFrames;
    assert.ok(initial && allView);
    assert.match(initial, /Team Z\.AI Usage · Current[\s\S]*87% left/);
    const [currentRow, builtinRow] = allView.split("zai-coding-cn Usage · Configured");
    assert.ok(currentRow && builtinRow, allView);
    assert.match(currentRow, /Team Z\.AI · Current\s+Unsupported: Usage reporting is not supported for Team Z\.AI/);
    assert.doesNotMatch(currentRow, /% left/);
    assert.doesNotMatch(allView, /Team Z\.AI Usage|87% left/);
    assert.match(builtinRow, /50% left[\s\S]*76% left/);
    assert.equal(h.statuses.get("usage"), undefined);
  } finally {
    tui.dispose();
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

test("concurrent Z.AI alias and built-in refreshes both return their own account's usage", async () => {
  const h = harness();
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { fetch } = mockQuota();
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.match(h.statuses.get("usage") ?? "", /87%/));
    const [alias, builtin] = await Promise.all([
      queryUsage({ events: mock.eventBus }, h.ctx, { providerId: aliasId, refresh: true }),
      queryUsage({ events: mock.eventBus }, h.ctx, { providerId: adapterId, refresh: true }),
    ]);
    assert.ok(alias.status === "ready", JSON.stringify(alias));
    assert.ok(builtin.status === "ready", JSON.stringify(builtin));
    assert.equal(alias.report.buckets.find((bucket) => bucket.id === "five-hour")?.remaining, 87);
    assert.equal(builtin.report.buckets.find((bucket) => bucket.id === "five-hour")?.remaining, 50);
  } finally {
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

test("publishing alias status after a model switch does not invalidate an in-flight built-in Z.AI refresh", async () => {
  const h = harness();
  h.state.selected = h.builtinModel;
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const releaseAliasAuth = deferred<void>();
  const releaseBuiltinQuota = deferred<void>();
  const getProviderAuth = h.registry.getProviderAuth.getMockImplementation();
  assert.ok(getProviderAuth);
  h.registry.getProviderAuth.mockImplementation(async (provider) => {
    if (provider === aliasId) await releaseAliasAuth.promise;
    return getProviderAuth(provider);
  });
  let holdBuiltinQuota = false;
  const { requests, fetch } = mockQuota(({ url, authorization }) =>
    holdBuiltinQuota && url === quotaUrl && authorization === builtinKey ? releaseBuiltinQuota.promise : undefined,
  );
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.match(h.statuses.get("usage") ?? "", /50%/));

    h.state.selected = h.model;
    for (const handler of mock.events.get("model_select") ?? []) await handler({ model: h.model }, h.ctx);
    await vi.waitFor(() => assert.ok(h.registry.getProviderAuth.mock.calls.some(([provider]) => provider === aliasId)));

    // Start the API refresh under the alias selection, then hold it until alias status publishes.
    holdBuiltinQuota = true;
    const beforeBuiltinRefresh = requests.length;
    const pendingBuiltin = queryUsage({ events: mock.eventBus }, h.ctx, {
      providerId: adapterId,
      refresh: true,
      timeoutMs: 2_000,
    });
    await vi.waitFor(() =>
      assert.deepEqual(requests[beforeBuiltinRefresh], { url: quotaUrl, authorization: builtinKey }),
    );
    releaseAliasAuth.resolve();
    await vi.waitFor(() => assert.match(h.statuses.get("usage") ?? "", /87%/));

    releaseBuiltinQuota.resolve();
    const builtin = await pendingBuiltin;
    assert.ok(builtin.status === "ready", JSON.stringify(builtin));
    assert.equal(builtin.providerId, adapterId);
    assert.equal(builtin.report.buckets.find((bucket) => bucket.id === "five-hour")?.remaining, 50);
    assert.match(h.statuses.get("usage") ?? "", /87%/);
  } finally {
    releaseAliasAuth.resolve();
    releaseBuiltinQuota.resolve();
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

test("refreshing the built-in Z.AI account does not evict alias usage before the next turn", async () => {
  const h = harness();
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { requests, fetch } = mockQuota();
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.match(h.statuses.get("usage") ?? "", /87%/));
    const beforeBuiltin = requests.length;
    const builtin = await queryUsage({ events: mock.eventBus }, h.ctx, { providerId: adapterId, refresh: true });
    assert.ok(builtin.status === "ready", JSON.stringify(builtin));
    assert.ok(requests.slice(beforeBuiltin).some((request) => request.authorization === builtinKey));
    const setStatus = vi.spyOn(h.ctx.ui, "setStatus");
    for (const handler of mock.events.get("turn_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() =>
      assert.ok(setStatus.mock.calls.some(([key, text]) => key === "usage" && /87%/.test(text ?? ""))),
    );
    assert.ok(!requests.slice(beforeBuiltin).some((request) => request.authorization === aliasKey));
  } finally {
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

test("Z.AI cache updates notify only the refreshed provider ID; session invalidation notifies both", async () => {
  const h = harness();
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { fetch } = mockQuota();
  const changes: UsageChangedV1[] = [];
  const off = mock.eventBus.on("usage:changed:v1", (event) => changes.push(event as UsageChangedV1));
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.match(h.statuses.get("usage") ?? "", /87%/));
    for (const providerId of [aliasId, adapterId]) {
      changes.length = 0;
      const result = await queryUsage({ events: mock.eventBus }, h.ctx, { providerId, refresh: true });
      assert.equal(result.status, "ready");
      assert.deepEqual(
        changes.filter((change) => change.reason === "updated").map((change) => change.providerId),
        [providerId],
      );
    }
    changes.length = 0;
  } finally {
    await shutdownMockPi(mock, h.ctx);
    off();
    fetch.mockRestore();
  }
  assert.deepEqual(
    new Set(changes.filter((change) => change.reason === "invalidated").map((change) => change.providerId)),
    new Set([aliasId, adapterId]),
  );
});

test("capabilities prefer an exact built-in ID over another adapter's official origin", async () => {
  const deepseekBaseUrl = "https://api.deepseek.com/v1";
  const h = harness({ model: aliasModel({ provider: adapterId, baseUrl: deepseekBaseUrl }) });
  h.registry.getProvider.mockImplementation((provider) =>
    provider === adapterId ? { baseUrl: deepseekBaseUrl } : undefined,
  );
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const { fetch } = mockQuota();
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    let offered: Promise<UsageCapabilitiesResultV1> | undefined;
    const request: UsageCapabilitiesRequestV1 = {
      session: h.ctx.sessionManager,
      sessionId: h.ctx.sessionManager.getSessionId(),
      providerId: adapterId,
      signal: new AbortController().signal,
      respond(result) {
        offered = Promise.resolve(result);
        return true;
      },
    };
    mock.eventBus.emit("usage:capabilities:v1", request);
    assert.ok(offered, "capabilities request was not accepted");
    assert.deepEqual(await offered, {
      status: "ready",
      providerId: adapterId,
      supported: true,
      measurements: ["quota", "reset-time"],
      supportsRefresh: true,
    });
    assert.equal(fetch.mock.calls.length, 0);
  } finally {
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});
