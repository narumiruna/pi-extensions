import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { afterEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { DEFAULT_USAGE_SETTINGS, type UsageSettingsRuntime, type UsageSettingsState } from "../src/settings.js";
import usageExtension from "../src/usage.js";
import { queryUsage, type UsageClientResult } from "./fixtures/usage-client.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function shutdownMockPi(mock: ReturnType<typeof createMockPi>, ctx: ExtensionContext) {
  for (const handler of mock.events.get("session_shutdown") ?? []) await handler({}, ctx);
}

function memorySettingsRuntime(patch: Partial<UsageSettingsState["settings"]>): UsageSettingsRuntime {
  let state: UsageSettingsState = {
    kind: "loaded",
    path: "/tmp/pi-usage.json",
    settings: { ...DEFAULT_USAGE_SETTINGS, ...patch },
    document: { ...patch },
  };
  const runtime: UsageSettingsRuntime = {
    get: () => structuredClone(state),
    reload: async () => structuredClone(state),
    update: async (next, signal) => {
      signal?.throwIfAborted();
      state = { ...state, settings: { ...state.settings, ...next }, document: { ...state.document, ...next } };
      return structuredClone(state);
    },
    updateSelectedTarget: async (providerId, targetId, signal, checkPublishedSelection) => {
      signal?.throwIfAborted();
      const selectedTargets = { ...state.settings.selectedTargets, [providerId]: targetId };
      const next = {
        ...state,
        settings: { ...state.settings, selectedTargets },
        document: { ...state.document, selectedTargets },
      };
      await checkPublishedSelection?.();
      signal?.throwIfAborted();
      state = next;
      return structuredClone(state);
    },
    flush: async () => undefined,
  };
  return runtime;
}

function menuRecorder(choices: string[]) {
  const screens: Array<{ title: string; options: string[] }> = [];
  const select = async (title: string, options: string[]) => {
    screens.push({ title, options });
    const choice = choices.shift() ?? "Close";
    return options.includes(choice) ? choice : undefined;
  };
  return { screens, select };
}

function oauthGrant(prefix: string, access: string) {
  return {
    type: "oauth" as const,
    access: `${prefix}${access}`,
    refresh: "synthetic-refresh",
    expires: Date.now() + 3_600_000,
  };
}

// ---------------------------------------------------------------------------
// A Codex alias reports through the openai-codex adapter, so its state carries the
// adapter id. Reset redemption only supports the built-in openai-codex account, so
// the alias menu must not offer an action that always fails.
// ---------------------------------------------------------------------------

function codexAccessToken(accountId: string): string {
  const payload = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } }))
    .toString("base64url")
    .replaceAll("=", "");
  return `header.${payload}.signature`;
}

const codexToken = codexAccessToken("account-123");

function codexContext(provider: string, variant = { id: "gpt-5.3-codex", name: "GPT-5.3 Codex" }) {
  const model = { ...variant, provider, baseUrl: "https://chatgpt.com/backend-api" };
  const known = (candidate: string) => candidate === "openai-codex" || candidate === model.provider;
  const registry = {
    find: vi.fn((candidate: string, id: string) =>
      candidate === model.provider && id === model.id ? model : undefined,
    ),
    getAvailable: () => [model],
    getAll: () => [model, { ...model, provider: "openai-codex", id: "gpt-5.3-codex-built-in" }],
    getProvider: vi.fn((candidate: string) => (known(candidate) ? { baseUrl: model.baseUrl } : undefined)),
    getProviderAuth: vi.fn(async (candidate: string) =>
      known(candidate) ? { auth: { apiKey: codexToken } } : undefined,
    ),
    getApiKeyAndHeaders: vi.fn(async () => ({ ok: true as const, apiKey: codexToken })),
    getProviderAuthStatus: (candidate: string) => ({ configured: known(candidate) }),
    getProviderDisplayName: (candidate: string) => candidate,
  };
  const recorder = menuRecorder([]);
  const context = createMockContext({ mode: "rpc", model, modelRegistry: registry, select: recorder.select });
  Object.defineProperty(context.ctx, "model", { get: () => model });
  return { ...context, ctx: context.ctx as ExtensionContext, model, registry, recorder };
}

test("a Codex alias never offers reset redemption, while the built-in openai-codex account still does", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        rate_limit: { primary_window: { used_percent: 80, limit_window_seconds: 18_000 } },
        rate_limit_reset_credits: { available_count: 1 },
      }),
      { status: 200 },
    );
  try {
    for (const provider of ["openai-codex", "team-codex"]) {
      const h = codexContext(provider);
      const mock = createMockPi();
      usageExtension(mock.pi, { credentialReader: () => undefined });
      const command = mock.commands.get("usage");
      assert.ok(command);
      try {
        for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
        await command.handler("", h.ctx);
        const [mainMenu] = h.recorder.screens;
        assert.ok(mainMenu, `no menu rendered for ${provider}`);
        assert.match(mainMenu.title, /20% left[\s\S]*Usage limit resets: 1 available/);
        const redeem = mainMenu.options.includes("Redeem usage limit reset…");
        assert.equal(redeem, provider === "openai-codex", `${provider} options: ${JSON.stringify(mainMenu.options)}`);
      } finally {
        await shutdownMockPi(mock, h.ctx);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a Codex Spark alias reports its model-specific limit on the status line", async () => {
  const spark = { id: "gpt-5.3-codex-spark", name: "GPT-5.3 Codex Spark" };
  const h = codexContext("team-codex", spark);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      rate_limit: { primary_window: { used_percent: 80, limit_window_seconds: 18_000 } },
      additional_rate_limits: [
        {
          limit_name: spark.name,
          metered_feature: spark.id,
          rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18_000 } },
        },
      ],
    }),
  );
  const mock = createMockPi();
  usageExtension(mock.pi, {
    credentialReader: () => undefined,
    settingsRuntime: memorySettingsRuntime({ codexStatusPercentage: "used", codexStatusResetCountdown: false }),
  });
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.equal(h.statuses.get("usage"), "codex spark 5h:10%"));
  } finally {
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});

// ---------------------------------------------------------------------------
// In the all-provider view, a credential change during the final gated batch
// must not leave the old account's usage on screen.
// ---------------------------------------------------------------------------

const anthropicOrigin = "https://api.anthropic.com";
const claudeAliasId = "team-claude";
const builtinGrantBefore = oauthGrant("sk-ant-oat-", "builtin-before");
const builtinGrantAfter = oauthGrant("sk-ant-oat-", "builtin-after");
const aliasGrantBefore = oauthGrant("sk-ant-oat-", "alias-before");
const aliasGrantAfter = oauthGrant("sk-ant-oat-", "alias-after");

function anthropicAliasContext(credentials: Record<string, ReturnType<typeof oauthGrant>>) {
  let model = { id: "claude-sonnet-4-6", name: "Claude", provider: claudeAliasId, baseUrl: anthropicOrigin };
  const builtinModel = { ...model, provider: "anthropic", id: "claude-sonnet-4-6-built-in" };
  const providers = new Map([
    [claudeAliasId, { baseUrl: anthropicOrigin }],
    ["anthropic", { baseUrl: anthropicOrigin }],
  ]);
  const registry = {
    find: vi.fn((provider: string, id: string) => (provider === model.provider && id === model.id ? model : undefined)),
    getAvailable: () => [model],
    getAll: () => [model, builtinModel],
    getProvider: vi.fn((provider: string) => providers.get(provider)),
    getProviderAuth: vi.fn(async (provider: string) => {
      const grant = credentials[provider];
      return grant && { source: "OAuth", auth: { apiKey: grant.access } };
    }),
    getApiKeyAndHeaders: vi.fn(async (candidate: { provider: string }) => ({
      ok: true as const,
      apiKey: credentials[candidate.provider]?.access,
    })),
    getProviderAuthStatus: (provider: string) => ({
      configured: provider === claudeAliasId || provider === "anthropic",
    }),
    getProviderDisplayName: (provider: string) => (provider === claudeAliasId ? "Team Claude" : provider),
  };
  const context = createMockContext({ mode: "tui", model, modelRegistry: registry });
  Object.defineProperty(context.ctx, "model", { get: () => model });
  return {
    ...context,
    ctx: context.ctx as ExtensionContext,
    registry,
    // Remove the provider registration without changing the selected model or stored grant.
    unregisterAlias: () => providers.delete(claudeAliasId),
    replaceAliasBaseUrl: (baseUrl: string) => {
      model = { ...model, baseUrl };
      providers.set(claudeAliasId, { baseUrl });
    },
  };
}

test.each([
  "alias during the final batch",
  "built-in during the final batch",
  "built-in after the final batch",
] as const)(
  "the all-provider view does not publish old Anthropic usage when the account changes: %s",
  async (rotatedAccount) => {
    vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "");
    const credentials = { anthropic: builtinGrantBefore, [claudeAliasId]: aliasGrantBefore };
    const h = anthropicAliasContext(credentials);
    const frames: string[] = [];
    let finalBatch = false;
    Object.assign(h.ctx.ui, {
      custom: async (factory: Parameters<ExtensionContext["ui"]["custom"]>[0]) => {
        const harness = createTuiHarness({ width: 120, rows: 40 });
        let menuScreen = false;
        let finalBatchScreen = false;
        const running = harness.custom(async (...args) => {
          const component = await factory(...args);
          menuScreen = "__piTuiKitScreen" in component && component.__piTuiKitScreen === true;
          finalBatchScreen =
            !menuScreen && component.render(120).join("\n").includes("Revalidating subscription usage");
          finalBatch = finalBatchScreen;
          return component;
        });
        try {
          await harness.waitForOpen();
          if (menuScreen) {
            frames.push(harness.render().join("\n"));
            if (frames.length === 1) {
              for (let row = 0; row < 3; row++) harness.press("tui.select.down");
              harness.press("tui.select.confirm");
            } else {
              harness.press("ctrl+c");
            }
          }
          const result = await running;
          if (finalBatchScreen && rotatedAccount === "built-in after the final batch") {
            credentials.anthropic = builtinGrantAfter;
            rotated = true;
          }
          return result;
        } finally {
          harness.dispose();
        }
      },
    });
    let rotated = false;
    let builtinReadsInFinalBatch = 0;
    const triggerId = rotatedAccount === "alias during the final batch" ? "anthropic" : claudeAliasId;
    const getProviderAuth = h.registry.getProviderAuth.getMockImplementation();
    assert.ok(getProviderAuth);
    h.registry.getProviderAuth.mockImplementation(async (provider) => {
      const auth = await getProviderAuth(provider);
      if (finalBatch && provider === triggerId && !rotated && rotatedAccount !== "built-in after the final batch") {
        if (rotatedAccount === "alias during the final batch") {
          credentials[claudeAliasId] = aliasGrantAfter;
        } else {
          // Wait for both the built-in cache lookup and its own auth confirmation
          // to read the old grant while alias auth is in flight.
          await vi.waitFor(() => assert.ok(builtinReadsInFinalBatch >= 2));
          credentials.anthropic = builtinGrantAfter;
        }
        rotated = true;
      }
      return auth;
    });
    const usedByAccess = new Map([
      [builtinGrantBefore.access, 8000],
      [builtinGrantAfter.access, 6000],
      [aliasGrantBefore.access, 1000],
      [aliasGrantAfter.access, 2000],
    ]);
    const queried = new Set<string>();
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const access = new Headers(init?.headers).get("Authorization")?.replace(/^Bearer\s+/u, "") ?? "";
      queried.add(access);
      const used = usedByAccess.get(access);
      assert.notEqual(used, undefined, `unexpected credential ${access}`);
      return Response.json({
        extra_usage: { is_enabled: true, currency: "USD", decimal_places: 2, used_credits: used, monthly_limit: 10000 },
      });
    });
    const mock = createMockPi();
    usageExtension(mock.pi, {
      settingsRuntime: memorySettingsRuntime({ anthropicExtraUsage: true }),
      credentialReader: (id) => {
        if (finalBatch && id === "anthropic") builtinReadsInFinalBatch++;
        return id === "anthropic" || id === claudeAliasId ? credentials[id] : undefined;
      },
    });
    const command = mock.commands.get("usage");
    assert.ok(command);
    try {
      for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
      await vi.waitFor(() => assert.equal(h.statuses.get("usage"), "anthropic $90.00 left"));
      await command.handler("", h.ctx);
      assert.ok(rotated, "the credential did not rotate during final revalidation");
      assert.ok(queried.has(builtinGrantBefore.access));
      const allView = frames[1];
      assert.ok(allView, `all-provider view did not render: ${JSON.stringify(frames)}`);
      if (rotatedAccount === "alias during the final batch") {
        assert.match(allView, /Claude Extra Usage · Configured[\s\S]*?Used this month:\s+\$80\.00/);
        assert.match(allView, /Claude Extra Usage · Current[\s\S]*?Used this month:\s+\$20\.00/);
        assert.doesNotMatch(allView, /\$10\.00/);
      } else {
        assert.match(allView, /Claude Extra Usage · Current[\s\S]*?Used this month:\s+\$10\.00/);
        assert.doesNotMatch(allView, /\$80\.00/);
        if (rotatedAccount === "built-in during the final batch") {
          assert.match(allView, /Claude Extra Usage · Configured[\s\S]*?Used this month:\s+\$60\.00/);
        } else {
          assert.match(allView, /anthropic · Configured\s+Query failed: The account changed while checking usage/);
        }
      }
    } finally {
      await shutdownMockPi(mock, h.ctx);
      fetch.mockRestore();
    }
  },
);

test.for([
  { name: "cancellation keeps the previous view", action: "cancel" },
  { name: "API refresh discards old alias figures", action: "refresh" },
  { name: "alias removed while confirmation awaits its auth", action: "remove-during-confirmation" },
  {
    name: "alias model and registration replaced while confirmation awaits its auth",
    action: "replace-during-confirmation",
  },
  {
    name: "same-ID alias model and same-origin registration replaced while the final batch awaits auth",
    action: "replace-during-final-batch",
  },
  { name: "alias removed after current revalidation, before the final batch", action: "remove-before-final-batch" },
] as const)("subscription account publication: $name", async ({ action }, t) => {
  vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "");
  const credentials = { anthropic: builtinGrantBefore, [claudeAliasId]: aliasGrantBefore };
  const h = anthropicAliasContext(credentials);
  const mock = createMockPi();
  const tui = createTuiHarness({ width: 120, rows: 40 });
  const authStarted = Promise.withResolvers<void>();
  const aliasGrantRead = Promise.withResolvers<void>();
  const releaseAuth = Promise.withResolvers<void>();
  const getProviderAuth = h.registry.getProviderAuth.getMockImplementation();
  assert.ok(getProviderAuth);
  const replaceDuringFinalBatch = action === "replace-during-final-batch";
  const changeRegistrationDuringConfirmation =
    action === "remove-during-confirmation" || action === "replace-during-confirmation";
  const heldLoader = replaceDuringFinalBatch ? "Revalidating subscription usage…" : "Confirming subscription accounts…";
  const precedingLoader = replaceDuringFinalBatch ? "Revalidating current usage…" : "Revalidating subscription usage…";
  const heldProvider =
    action === "remove-before-final-batch"
      ? undefined
      : action === "cancel" || action === "refresh"
        ? "anthropic"
        : claudeAliasId;
  let holdAuth = false;
  let stalledAuth: ReturnType<typeof getProviderAuth> | undefined;
  h.registry.getProviderAuth.mockImplementation((provider) => {
    const auth = getProviderAuth(provider);
    if (!holdAuth || provider !== heldProvider || stalledAuth) return auth;
    stalledAuth = releaseAuth.promise.then(() => auth);
    authStarted.resolve();
    return stalledAuth;
  });

  const menuFrames: string[] = [];
  let statusOnAllView: string | undefined;
  let holdAuthInNextLoader = false;
  let heldLoaderOpened = false;
  let removedBeforeFinalBatch = false;
  let authTaskResult: unknown;
  let refreshResult: UsageClientResult | undefined;
  const custom: typeof tui.custom = async (factory, options) => {
    // The task can start reading auth before its loader opens.
    holdAuth = holdAuthInNextLoader;
    const running = tui.custom(factory, options);
    await tui.waitForOpen();
    const frame = tui.render().join("\n");
    holdAuthInNextLoader = frame.includes(precedingLoader);
    if (
      action === "remove-before-final-batch" &&
      !removedBeforeFinalBatch &&
      frame.includes("Revalidating current usage…")
    ) {
      // Let the task finish, then remove the registration before its caller can start the final batch.
      const result = await running;
      assert.partialDeepStrictEqual(result, { kind: "completed" });
      removedBeforeFinalBatch = h.unregisterAlias();
      assert.ok(removedBeforeFinalBatch);
      return result;
    }
    if (frame.includes("Provider usage")) {
      menuFrames.push(frame);
      if (menuFrames.length === 1) {
        for (let row = 0; row < 3; row++) tui.press("tui.select.down");
        tui.press("tui.select.confirm");
      } else {
        statusOnAllView = h.statuses.get("usage");
        tui.press("ctrl+c");
      }
    } else if (heldProvider && frame.includes(heldLoader)) {
      heldLoaderOpened = true;
      const ready =
        action === "refresh" ? Promise.all([authStarted.promise, aliasGrantRead.promise]) : authStarted.promise;
      const authPending = await Promise.race([ready.then(() => true), running.then(() => false)]);
      assert.ok(authPending, `${heldProvider} auth did not start during ${heldLoader}`);
      if (changeRegistrationDuringConfirmation) assert.equal(h.statuses.get("usage"), "anthropic $90.00 left");
      if (action === "cancel") {
        tui.press("ctrl+c");
      } else {
        try {
          if (action === "remove-during-confirmation") {
            assert.ok(h.unregisterAlias());
          } else if (action === "replace-during-confirmation" || replaceDuringFinalBatch) {
            h.replaceAliasBaseUrl(`${anthropicOrigin}/replacement`);
          } else {
            // Let the alias finish confirmation from its old grant. The fake auth has
            // only promise continuations left, while the built-in check is still held.
            await nextTurn();
            credentials[claudeAliasId] = aliasGrantAfter;
            refreshResult = await queryUsage({ events: mock.eventBus }, h.ctx, {
              providerId: claudeAliasId,
              refresh: true,
            });
          }
        } finally {
          releaseAuth.resolve();
        }
      }
      authTaskResult = await running;
    }
    return running;
  };
  Object.assign(h.ctx.ui, { custom });

  const usedByAuthorization = new Map([
    [`Bearer ${builtinGrantBefore.access}`, 8000],
    [`Bearer ${aliasGrantBefore.access}`, 1000],
    [`Bearer ${aliasGrantAfter.access}`, 2000],
  ]);
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    const authorization = new Headers(init?.headers).get("Authorization");
    const used = usedByAuthorization.get(authorization ?? "");
    assert.notEqual(used, undefined, "unexpected credential");
    return Response.json({
      extra_usage: { is_enabled: true, currency: "USD", decimal_places: 2, used_credits: used, monthly_limit: 10000 },
    });
  });
  let running: Promise<unknown> | undefined;
  t.onTestFinished(async () => {
    try {
      await shutdownMockPi(mock, h.ctx);
    } finally {
      tui.dispose();
      releaseAuth.resolve();
      await stalledAuth;
      await running?.catch(() => undefined);
      fetch.mockRestore();
    }
  });
  usageExtension(mock.pi, {
    settingsRuntime: memorySettingsRuntime({ anthropicExtraUsage: true }),
    credentialReader: (id) => {
      const grant = id === "anthropic" || id === claudeAliasId ? credentials[id] : undefined;
      if (holdAuth && id === claudeAliasId && grant === aliasGrantBefore) aliasGrantRead.resolve();
      return grant;
    },
  });
  const command = mock.commands.get("usage");
  assert.ok(command);
  for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
  running = Promise.resolve(command.handler("", h.ctx));
  await running;

  if (heldProvider) assert.ok(heldLoaderOpened, `${heldLoader} did not render`);
  if (action === "remove-before-final-batch" || action === "remove-during-confirmation") {
    assert.equal(h.registry.getProvider(claudeAliasId), undefined, "the alias registration was not removed");
  }
  assert.equal(menuFrames.length, 2);
  const [initial, allView] = menuFrames;
  assert.ok(initial && allView);
  const oldAliasUsage = /Claude Extra Usage · Current[\s\S]*?Used this month:\s+\$10\.00/u;
  assert.match(initial, oldAliasUsage);
  assert.doesNotMatch(initial, / · Configured/u);
  if (action === "cancel") {
    // The task and the reopened menu must finish while the built-in auth read is still blocked.
    assert.deepEqual(authTaskResult, { kind: "cancelled" });
    assert.match(allView, oldAliasUsage);
    assert.doesNotMatch(allView, / · Configured/u);
    return;
  }
  if (action === "refresh") {
    assert.ok(refreshResult?.status === "ready", `alias refresh did not succeed: ${JSON.stringify(refreshResult)}`);
    assert.equal(refreshResult.providerId, claudeAliasId);
    assert.equal(refreshResult.source, "refresh");
    assert.equal(refreshResult.report.metrics.find((metric) => metric.id === "extra-usage-used")?.value, "20.00");
  }
  if (action === "remove-before-final-batch") {
    assert.match(allView, /Team Claude · Current\s+Unsupported: Usage reporting is not supported for Team Claude\./u);
  } else {
    assert.match(allView, /Team Claude · Current\s+Query failed: The account changed while checking usage/u);
  }
  assert.doesNotMatch(allView, /\$(?:10|90)\.00/u);
  assert.match(allView, /^ *Claude Extra Usage · Configured\s+Semantics:[^\n]+\s+Used this month: +\$80\.00/mu);
  if (action === "refresh" || changeRegistrationDuringConfirmation) {
    assert.equal(statusOnAllView, undefined, "the published view still had stale alias usage on the status line");
  }
});
