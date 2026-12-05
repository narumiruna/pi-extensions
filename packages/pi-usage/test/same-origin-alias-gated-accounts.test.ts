import assert from "node:assert/strict";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { DEFAULT_USAGE_SETTINGS, type UsageSettingsRuntime, type UsageSettingsState } from "../src/settings.js";
import usageExtension from "../src/usage.js";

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

function codexContext(provider: string) {
  const model = { id: "gpt-5.3-codex", name: "GPT-5.3 Codex", provider, baseUrl: "https://chatgpt.com/backend-api" };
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

// ---------------------------------------------------------------------------
// In the all-provider view, the final gated batch must revalidate the selected alias
// account too, after its adapter's built-in account, so a credential rotation during
// that batch never leaves the earlier account's report on screen.
// ---------------------------------------------------------------------------

const anthropicOrigin = "https://api.anthropic.com";
const claudeAliasId = "team-claude";
const builtinAnthropicGrant = oauthGrant("sk-ant-oat-", "synthetic-builtin");
const aliasGrantBefore = oauthGrant("sk-ant-oat-", "alias-before");
const aliasGrantAfter = oauthGrant("sk-ant-oat-", "alias-after");

function anthropicAliasContext(aliasCredential: { access: string }) {
  const model = { id: "claude-sonnet-4-6", name: "Claude", provider: claudeAliasId, baseUrl: anthropicOrigin };
  const registry = {
    find: vi.fn((provider: string, id: string) => (provider === model.provider && id === model.id ? model : undefined)),
    getAvailable: () => [model],
    getAll: () => [model, { ...model, provider: "anthropic", id: "claude-sonnet-4-6-built-in" }],
    getProvider: vi.fn((provider: string) =>
      provider === claudeAliasId || provider === "anthropic" ? { baseUrl: anthropicOrigin } : undefined,
    ),
    getProviderAuth: vi.fn(async (provider: string) => {
      if (provider === claudeAliasId) return { source: "OAuth", auth: { apiKey: aliasCredential.access } };
      if (provider === "anthropic") return { source: "OAuth", auth: { apiKey: builtinAnthropicGrant.access } };
      return undefined;
    }),
    getApiKeyAndHeaders: vi.fn(async (candidate: { provider: string }) => ({
      ok: true as const,
      apiKey: candidate.provider === claudeAliasId ? aliasCredential.access : builtinAnthropicGrant.access,
    })),
    getProviderAuthStatus: (provider: string) => ({
      configured: provider === claudeAliasId || provider === "anthropic",
    }),
    getProviderDisplayName: (provider: string) => (provider === claudeAliasId ? "Team Claude" : provider),
  };
  const recorder = menuRecorder(["View all configured providers…", "Close"]);
  const context = createMockContext({ mode: "rpc", model, modelRegistry: registry, select: recorder.select });
  Object.defineProperty(context.ctx, "model", { get: () => model });
  return { ...context, ctx: context.ctx as ExtensionContext, model, registry, recorder };
}

test("the all-provider view revalidates a selected gated alias in the final batch, after its adapter's built-in account", async () => {
  vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "");
  const aliasCredential = { access: aliasGrantBefore.access };
  const h = anthropicAliasContext(aliasCredential);
  const usedByAccess = new Map<string, number>([
    [builtinAnthropicGrant.access, 8000],
    [aliasGrantBefore.access, 1000],
    [aliasGrantAfter.access, 2000],
  ]);
  const order: string[] = [];
  let builtinFetches = 0;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    const authorization = new Headers(init?.headers).get("Authorization") ?? "";
    const access = /^Bearer\s+(.+)$/u.exec(authorization)?.[1] ?? authorization;
    order.push(access);
    const used = usedByAccess.get(access);
    if (used === undefined) throw new Error(`unexpected credential ${access}`);
    if (access === builtinAnthropicGrant.access && ++builtinFetches === 2)
      aliasCredential.access = aliasGrantAfter.access;
    return new Response(
      JSON.stringify({
        extra_usage: { is_enabled: true, currency: "USD", decimal_places: 2, used_credits: used, monthly_limit: 10000 },
      }),
    );
  });
  const mock = createMockPi();
  usageExtension(mock.pi, {
    settingsRuntime: memorySettingsRuntime({ anthropicExtraUsage: true }),
    credentialReader: (id) =>
      structuredClone(
        id === claudeAliasId ? { ...aliasGrantBefore, access: aliasCredential.access } : builtinAnthropicGrant,
      ),
  });
  const command = mock.commands.get("usage");
  assert.ok(command);
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await command.handler("", h.ctx);
    const allView = h.recorder.screens[1]?.title;
    assert.ok(allView, `all-provider view did not render: ${JSON.stringify(h.recorder.screens)}`);
    assert.match(allView, /Claude Extra Usage · Configured[\s\S]*?Used this month:\s+\$80\.00/);
    assert.match(allView, /Claude Extra Usage · Current[\s\S]*?Used this month:\s+\$20\.00/);
    assert.doesNotMatch(allView, /\$10\.00/);
    const firstBuiltin = order.indexOf(builtinAnthropicGrant.access);
    const secondBuiltin = order.indexOf(builtinAnthropicGrant.access, firstBuiltin + 1);
    assert.ok(firstBuiltin >= 0 && secondBuiltin > firstBuiltin, `built-in account order: ${JSON.stringify(order)}`);
    assert.equal(order[secondBuiltin + 1], aliasGrantAfter.access);
  } finally {
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});
