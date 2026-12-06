import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { OAuthCredential } from "@earendil-works/pi-ai";
import { type ExtensionContext, initTheme } from "@earendil-works/pi-coding-agent";
import { getKeybindings } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { OPENAI_CHATGPT_ADAPTER } from "../src/providers/openai-chatgpt.js";
import { resolveUsageAuth, SUPPORTED_ADAPTERS } from "../src/query.js";
import { DEFAULT_USAGE_SETTINGS, type UsageSettingsRuntime, type UsageSettingsState } from "../src/settings.js";
import type { PiModel } from "../src/types.js";
import usageExtension from "../src/usage.js";
import { queryUsage, type UsageChangedV1 } from "./fixtures/usage-client.js";

initTheme("dark", false);

async function shutdownMockPi(mock: ReturnType<typeof createMockPi>, ctx: ExtensionContext) {
  for (const handler of mock.events.get("session_shutdown") ?? []) await handler({}, ctx);
}

function memorySettingsRuntime(options: { selectedTargets?: Record<string, string> } = {}): {
  runtime: UsageSettingsRuntime;
  state: () => UsageSettingsState;
} {
  let state: UsageSettingsState = {
    kind: "loaded",
    path: "/tmp/pi-usage.json",
    settings: {
      ...DEFAULT_USAGE_SETTINGS,
      codexFastMode: false,
      codexStatusResetCountdown: false,
      codexStatusPercentage: "remaining",
      selectedTargets: { ...options.selectedTargets },
    },
    document: { codexFastMode: false, selectedTargets: { ...options.selectedTargets } },
  };
  const runtime: UsageSettingsRuntime = {
    get: () => structuredClone(state),
    reload: async () => structuredClone(state),
    update: async (patch, signal) => {
      signal?.throwIfAborted();
      state = {
        ...state,
        settings: { ...state.settings, ...patch },
        document: { ...state.document, ...patch },
      };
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
  return { runtime, state: () => structuredClone(state) };
}

// ---------------------------------------------------------------------------
// Finding 1: alias OAuth credential discovery must key the selected provider id.
// ---------------------------------------------------------------------------

const openaiAliasId = "team-openai";
const openaiAliasModel: PiModel = {
  id: "gpt-6.1-sol",
  name: "GPT-6.1 Sol",
  provider: openaiAliasId,
  baseUrl: "https://api.openai.com/v1",
  api: "openai-completions",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 128_000,
};
const aliasGrant = {
  type: "oauth",
  access: "synthetic-alias-access",
  refresh: "synthetic-alias-refresh",
  expires: Date.now() + 3_600_000,
  clientId: "synthetic-alias-client",
  scopes: ["chatgpt.tokens.use.direct"],
} satisfies OAuthCredential;
const builtinGrant = {
  ...aliasGrant,
  access: "synthetic-builtin-access",
  refresh: "synthetic-builtin-refresh",
  clientId: "synthetic-builtin-client",
};

function openaiAliasContext(options: { mode?: "rpc" | "tui" } = {}) {
  const model = openaiAliasModel;
  const registry = {
    find: vi.fn((provider: string, id: string) => (provider === model.provider && id === model.id ? model : undefined)),
    getAvailable: (): PiModel[] => [model],
    getAll: (): PiModel[] => [model, { ...model, provider: "openai", id: "gpt-6.1-sol-built-in" }],
    getProvider: vi.fn((provider: string) =>
      provider === openaiAliasId
        ? { baseUrl: model.baseUrl }
        : provider === "openai"
          ? { baseUrl: model.baseUrl }
          : undefined,
    ),
    getProviderAuth: vi.fn(async (provider: string) => {
      if (provider === openaiAliasId) return { source: "OAuth", auth: { apiKey: aliasGrant.access } };
      if (provider === "openai") return { source: "OAuth", auth: { apiKey: builtinGrant.access } };
      return undefined;
    }),
    getApiKeyAndHeaders: vi.fn(async (candidate: PiModel) => ({
      ok: true as const,
      apiKey: candidate.provider === openaiAliasId ? aliasGrant.access : builtinGrant.access,
    })),
    getProviderAuthStatus: (provider: string) => ({
      configured: provider === openaiAliasId || provider === "openai",
      source: "synthetic",
      label: "synthetic",
    }),
    getProviderDisplayName: (provider: string) => (provider === openaiAliasId ? "Team OpenAI" : provider),
  };
  const context = createMockContext({ mode: options.mode ?? "rpc", model, modelRegistry: registry });
  Object.defineProperty(context.ctx, "model", { get: () => model });
  const ctx = context.ctx as ExtensionContext;
  return { ...context, ctx, registry, model };
}

test("an alias's OAuth credential discovery reads the selected provider id, never the built-in adapter id", async () => {
  const h = openaiAliasContext();
  const waitUntilReady = vi.fn(async (_ctx: ExtensionContext, _providerId: string) => true);
  const candidateReader = Object.assign(
    vi.fn((_ctx: ExtensionContext, providerId: string) => ({
      ok: true as const,
      candidates: providerId === openaiAliasId ? [aliasGrant] : [builtinGrant],
    })),
    { waitUntilReady },
  );
  const adapter = SUPPORTED_ADAPTERS.find((candidate) => candidate.id === "openai");
  assert.ok(adapter);
  const auth = await resolveUsageAuth(
    h.ctx,
    OPENAI_CHATGPT_ADAPTER,
    undefined,
    () => undefined,
    candidateReader,
    undefined,
    {
      providerId: openaiAliasId,
    },
  );
  assert.ok(auth);
  assert.equal(auth.apiKey, aliasGrant.access);
  assert.deepEqual(
    candidateReader.mock.calls.map((call) => call[1]),
    [openaiAliasId],
  );
  assert.deepEqual(
    waitUntilReady.mock.calls.map((call) => call[1]),
    [openaiAliasId],
  );
  assert.ok(!h.registry.getProviderAuth.mock.calls.some((call) => call[0] === "openai"));
});

test("an alias's fallback OAuth credential discovery reads the selected provider's stored credential", async () => {
  const h = openaiAliasContext();
  const credentialReader = vi.fn((providerId: string) => (providerId === openaiAliasId ? aliasGrant : builtinGrant));
  const auth = await resolveUsageAuth(
    h.ctx,
    OPENAI_CHATGPT_ADAPTER,
    undefined,
    credentialReader,
    undefined,
    undefined,
    {
      providerId: openaiAliasId,
    },
  );
  assert.ok(auth);
  assert.equal(auth.apiKey, aliasGrant.access);
  assert.deepEqual(credentialReader.mock.calls, [[openaiAliasId]]);
});

// ---------------------------------------------------------------------------
// Finding 2: alias target selection must revalidate with the selected identity.
// ---------------------------------------------------------------------------

const fireworksAliasId = "team:fireworks";
const fireworksAliasModel: PiModel = {
  id: "accounts/fireworks/models/kimi-k2p6",
  name: "Kimi K2.6",
  provider: fireworksAliasId,
  baseUrl: "https://api.fireworks.ai/inference",
  api: "openai-completions",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 128_000,
};
const fireworksAliasKey = "synthetic-team-fireworks-key";
const fireworksBuiltinKey = "synthetic-builtin-fireworks-key";

function fireworksAliasHarness(options: { selectedTargets?: Record<string, string>; mode?: "rpc" | "tui" } = {}) {
  const model = fireworksAliasModel;
  const registry = {
    find: vi.fn((provider: string, id: string) => (provider === model.provider && id === model.id ? model : undefined)),
    getAvailable: (): PiModel[] => [model],
    getAll: (): PiModel[] => [model, { ...model, provider: "fireworks", id: "accounts/fireworks/models/builtin" }],
    getProvider: vi.fn((provider: string) =>
      provider === fireworksAliasId
        ? { baseUrl: model.baseUrl }
        : provider === "fireworks"
          ? { baseUrl: model.baseUrl }
          : undefined,
    ),
    getProviderAuth: vi.fn(async (provider: string) => {
      if (provider === fireworksAliasId) return { auth: { apiKey: fireworksAliasKey } };
      if (provider === "fireworks") return { auth: { apiKey: fireworksBuiltinKey } };
      return undefined;
    }),
    getApiKeyAndHeaders: vi.fn(
      async (candidate: PiModel): Promise<{ ok: true; apiKey: string } | undefined> => ({
        ok: true,
        apiKey: candidate.provider === fireworksAliasId ? fireworksAliasKey : fireworksBuiltinKey,
      }),
    ),
    getProviderAuthStatus: (provider: string) => ({
      configured: provider === fireworksAliasId || provider === "fireworks",
      source: "synthetic",
      label: "synthetic",
    }),
    getProviderDisplayName: (provider: string) => (provider === fireworksAliasId ? "Team Fireworks" : "Fireworks"),
  };
  const requests: Array<{ url: string; authorization: string | null }> = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get("authorization");
    requests.push({ url, authorization });
    if (url.includes("/v1/accounts?")) {
      const accounts =
        authorization === `Bearer ${fireworksAliasKey}`
          ? [{ name: "accounts/team-one" }, { name: "accounts/team-two" }]
          : [{ name: "accounts/acme" }];
      return Response.json({ accounts });
    }
    const match = /\/v1\/accounts\/([^/]+)\/billing\/summary/u.exec(url);
    const amount = match?.[1] === "team-two" ? "5" : match?.[1] === "team-one" ? "2" : "9";
    return Response.json(
      { lineItems: [{ series: "SERVERLESS", totalCost: { currencyCode: "USD", units: amount, nanos: 0 } }] },
      { status: 200 },
    );
  });
  const settings = memorySettingsRuntime({ selectedTargets: options.selectedTargets });
  const screens: string[] = [];
  const targetPickerTitles: string[] = [];
  const targetPickerOptions: string[][] = [];
  const menuSelections: string[] = [];
  const context = createMockContext({
    hasUI: true,
    mode: options.mode ?? "rpc",
    model,
    select: async (title: string, options: string[]) => {
      if (title.startsWith("Select account for ")) {
        targetPickerTitles.push(title);
        targetPickerOptions.push(options);
        return "team-two";
      }
      screens.push(title);
      const next = menuSelections.shift();
      if (next !== undefined && options.includes(next)) return next;
      return options.includes("Close") ? "Close" : undefined;
    },
    modelRegistry: registry,
  });
  Object.defineProperty(context.ctx, "model", { get: () => model });
  const mock = createMockPi();
  usageExtension(mock.pi, { settingsRuntime: settings.runtime });
  const command = mock.commands.get("usage");
  assert.ok(command);
  return {
    ...context,
    requests,
    fetch,
    settings,
    screens,
    registry,
    targetPickerTitles,
    targetPickerOptions,
    menuSelections,
    mock,
    command,
    model,
  };
}

test("selecting a Fireworks alias account preserves the built-in provider's disjoint selection", async () => {
  const h = fireworksAliasHarness({ selectedTargets: { fireworks: "acme" } });
  try {
    h.menuSelections.push("Select account…", "Close");
    await h.command.handler("", h.ctx);
    const expectedTargets = { fireworks: "acme", [fireworksAliasId]: "team-two" };
    assert.deepEqual(h.settings.state().settings.selectedTargets, expectedTargets);
    assert.deepEqual(h.settings.state().document?.selectedTargets, expectedTargets);
    for (const request of h.requests.filter((request) => request.url.includes("/v1/accounts?"))) {
      assert.equal(request.authorization, `Bearer ${fireworksAliasKey}`);
    }
    const billing = h.requests.find((request) => request.url.includes("/v1/accounts/team-two/billing/summary"));
    assert.ok(billing);
    assert.equal(billing.authorization, `Bearer ${fireworksAliasKey}`);
    assert.ok(!h.requests.some((request) => request.authorization === `Bearer ${fireworksBuiltinKey}`));
    assert.deepEqual(h.targetPickerTitles, ["Select account for Team Fireworks"]);
  } finally {
    await shutdownMockPi(h.mock, h.ctx);
    h.fetch.mockRestore();
  }
});

test("a target-enabled alias's ready-state Change account picker lists the selected account's choices", async () => {
  const h = fireworksAliasHarness({ selectedTargets: { [fireworksAliasId]: "team-one" } });
  try {
    h.menuSelections.push("Change account…", "Close");
    await h.command.handler("", h.ctx);
    const picker = h.targetPickerOptions.at(-1);
    assert.ok(picker);
    assert.deepEqual(picker, ["team-one", "team-two"]);
    for (const request of h.requests.filter((request) => request.url.includes("/v1/accounts?"))) {
      assert.equal(request.authorization, `Bearer ${fireworksAliasKey}`);
    }
    assert.deepEqual(h.targetPickerTitles, ["Select account for Team Fireworks"]);
    assert.deepEqual(h.settings.state().settings.selectedTargets, { [fireworksAliasId]: "team-two" });
    const billing = h.requests.find((request) => request.url.includes("/v1/accounts/team-two/billing/summary"));
    assert.ok(billing);
    assert.equal(billing.authorization, `Bearer ${fireworksAliasKey}`);
  } finally {
    await shutdownMockPi(h.mock, h.ctx);
    h.fetch.mockRestore();
  }
});

test.each(["before the save commits", "during the post-save refresh"] as const)(
  "Fireworks alias usage follows the saved selection when Ctrl+C is pressed %s",
  async (phase) => {
    const h = fireworksAliasHarness({ mode: "tui", selectedTargets: { [fireworksAliasId]: "team-one" } });
    const beforeSave = phase === "before the save commits";
    const expectedTarget = beforeSave ? "team-one" : "team-two";
    const operationStarted = Promise.withResolvers<AbortSignal>();
    const stopAtCancellation = (signal: AbortSignal | null | undefined): Promise<never> => {
      assert.ok(signal);
      signal.throwIfAborted();
      operationStarted.resolve(signal);
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    };
    if (beforeSave) {
      const updateSelectedTarget = h.settings.runtime.updateSelectedTarget;
      h.settings.runtime.updateSelectedTarget = (providerId, targetId, signal, checkPublishedSelection) =>
        updateSelectedTarget(providerId, targetId, signal, async () => {
          await checkPublishedSelection?.();
          await stopAtCancellation(signal);
        });
    } else {
      const fetch = h.fetch.getMockImplementation();
      assert.ok(fetch);
      h.fetch.mockImplementation(async (input, init) => {
        const response = await fetch(input, init);
        if (String(input).includes("/v1/accounts/team-two/billing/summary")) {
          await stopAtCancellation(init?.signal);
        }
        return response;
      });
    }
    const frames: Array<{ text: string; status: string | undefined }> = [];
    let targetAtCancellation: string | undefined;
    let interruptedSignal: AbortSignal | undefined;
    Object.assign((h.ctx as ExtensionContext).ui, {
      custom: async (factory: Parameters<ExtensionContext["ui"]["custom"]>[0]) => {
        const tui = createTuiHarness({ width: 120, rows: 40, keybindings: getKeybindings() });
        const running = tui.custom(factory);
        try {
          await tui.waitForOpen();
          const text = tui.render().join("\n");
          if (text.includes("Provider usage")) {
            frames.push({ text, status: h.statuses.get("usage") });
            if (frames.length === 1) {
              tui.press("tui.select.down"); // Settings
              tui.press("tui.select.down"); // Change account
              tui.press("tui.select.confirm");
            } else {
              tui.press("ctrl+c");
            }
          } else {
            // Let other loaders finish normally. Cancel only once the gated operation starts.
            const signal = await Promise.race([operationStarted.promise, running]);
            if (signal instanceof AbortSignal && !signal.aborted && tui.isOpen) {
              interruptedSignal = signal;
              targetAtCancellation = h.settings.state().settings.selectedTargets[fireworksAliasId];
              tui.press("ctrl+c");
            }
          }
          return await running;
        } finally {
          tui.dispose();
        }
      },
    });
    try {
      for (const handler of h.mock.events.get("session_start") ?? []) await handler({}, h.ctx);
      await h.command.handler("", h.ctx);
      assert.deepEqual(h.targetPickerTitles, ["Select account for Team Fireworks"]);
      assert.equal(interruptedSignal?.aborted, true, `Ctrl+C did not cancel the operation ${phase}`);
      assert.equal(targetAtCancellation, expectedTarget);
      assert.deepEqual(h.settings.state().settings.selectedTargets, { [fireworksAliasId]: expectedTarget });
      assert.equal(frames.length, 2, "the usage menu did not reopen after cancellation");
      const [initial, reopened] = frames;
      assert.ok(initial && reopened);
      assert.match(initial.text, /Account: team-one[\s\S]*USD 2\b/u);
      assert.equal(initial.status, "fireworks USD 2");
      if (beforeSave) {
        assert.match(reopened.text, /Account: team-one[\s\S]*USD 2\b/u);
        assert.equal(reopened.status, "fireworks USD 2");
      } else {
        assert.doesNotMatch(reopened.text, /team-one|USD 2\b/u);
        assert.doesNotMatch(reopened.status ?? "", /USD 2\b/u);
      }
    } finally {
      await shutdownMockPi(h.mock, h.ctx);
      h.fetch.mockRestore();
    }
  },
);

test("a Fireworks alias save clears the old status even after turn_start takes status ownership", async () => {
  const h = fireworksAliasHarness({ selectedTargets: { [fireworksAliasId]: "team-one" } });
  const oldChip = "fireworks USD 2";
  const setStatus = vi.spyOn((h.ctx as ExtensionContext).ui, "setStatus");
  const savePaused = Promise.withResolvers<void>();
  const finishSave = Promise.withResolvers<void>();
  const updateSelectedTarget = h.settings.runtime.updateSelectedTarget;
  h.settings.runtime.updateSelectedTarget = (providerId, targetId, signal, checkPublishedSelection) =>
    updateSelectedTarget(providerId, targetId, signal, async () => {
      await checkPublishedSelection?.();
      savePaused.resolve();
      await finishSave.promise;
    });

  try {
    for (const handler of h.mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    h.menuSelections.push("Change account…", "Close");
    const switching = Promise.resolve(h.command.handler("", h.ctx));
    try {
      await Promise.race([savePaused.promise, switching.then(() => assert.fail("the save did not pause"))]);
      assert.equal(h.statuses.get("usage"), oldChip);
      setStatus.mockClear();

      // The same model refreshes under a newer generation while team-one is still saved.
      for (const handler of h.mock.events.get("turn_start") ?? []) await handler({}, h.ctx);
      await vi.waitFor(() => assert.deepEqual(setStatus.mock.lastCall, ["usage", oldChip]));
      assert.equal(h.settings.state().settings.selectedTargets[fireworksAliasId], "team-one");
    } finally {
      finishSave.resolve();
      await switching;
    }

    assert.equal(h.settings.state().settings.selectedTargets[fireworksAliasId], "team-two");
    assert.notEqual(h.statuses.get("usage"), oldChip, "the committed save left the team-one chip visible");
  } finally {
    await shutdownMockPi(h.mock, h.ctx);
    h.fetch.mockRestore();
  }
});

test("changing a Fireworks alias account does not invalidate an in-flight built-in Fireworks API refresh", async () => {
  const h = fireworksAliasHarness({ selectedTargets: { fireworks: "acme", [fireworksAliasId]: "team-one" } });
  const releaseBilling = Promise.withResolvers<void>();
  const fetch = h.fetch.getMockImplementation();
  assert.ok(fetch);
  const isBuiltinBilling = ({ url, authorization }: (typeof h.requests)[number]) =>
    url.includes("/v1/accounts/acme/billing/summary") && authorization === `Bearer ${fireworksBuiltinKey}`;
  h.fetch.mockImplementation(async (input, init) => {
    const response = await fetch(input, init);
    if (isBuiltinBilling({ url: String(input), authorization: new Headers(init?.headers).get("authorization") })) {
      await releaseBilling.promise;
    }
    return response;
  });
  const invalidated = new Set<string>();
  const off = h.mock.eventBus.on("usage:changed:v1", (event) => {
    const change = event as UsageChangedV1;
    if (change.reason === "invalidated") invalidated.add(change.providerId);
  });
  try {
    for (const handler of h.mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    const client = { events: h.mock.eventBus };
    // Expose the alias's old account to an API consumer before the menu invalidates it.
    const alias = await queryUsage(client, h.ctx, { providerId: fireworksAliasId, refresh: true });
    assert.ok(alias.status === "ready", `alias refresh did not succeed: ${JSON.stringify(alias)}`);
    assert.equal(alias.report.accountLabel, "team-one");

    const refresh = queryUsage(client, h.ctx, { providerId: "fireworks", refresh: true });
    await vi.waitFor(() => assert.ok(h.requests.some(isBuiltinBilling), "built-in billing fetch did not start"));

    h.menuSelections.push("Change account…", "Close");
    await h.command.handler("", h.ctx);
    assert.deepEqual(h.settings.state().settings.selectedTargets, {
      fireworks: "acme",
      [fireworksAliasId]: "team-two",
    });

    releaseBilling.resolve();
    const result = await refresh;
    assert.ok(result.status === "ready", `built-in refresh did not succeed: ${JSON.stringify(result)}`);
    assert.equal(result.providerId, "fireworks");
    assert.equal(result.source, "refresh");
    assert.equal(result.report.accountLabel, "acme");
    assert.equal(result.report.metrics.find((metric) => metric.id === "usd-total")?.value, "9");
    assert.deepEqual([...invalidated], [fireworksAliasId]);
  } finally {
    releaseBilling.resolve();
    off();
    await shutdownMockPi(h.mock, h.ctx);
    h.fetch.mockRestore();
  }
});

test("a Fireworks alias with a saved account and no credentials settles as auth unavailable", async () => {
  const selectedTargets = { [fireworksAliasId]: "team-one" };
  const h = fireworksAliasHarness({ selectedTargets });
  const setStatus = vi.spyOn((h.ctx as ExtensionContext).ui, "setStatus");
  let authReads = 0;
  h.registry.getProviderAuth.mockImplementation(async () => {
    // Stop a broken refresh loop so it cannot starve the test's event loop.
    if (++authReads > 8) throw new DOMException("Stopped repeated auth reads", "AbortError");
    return undefined;
  });
  h.registry.getApiKeyAndHeaders.mockResolvedValue(undefined);
  try {
    for (const handler of h.mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await setImmediate();
    assert.equal(h.statuses.get("usage"), "auth unavailable");
    assert.equal(setStatus.mock.calls.filter(([key, text]) => key === "usage" && text === "checking").length, 1);

    await h.command.handler("", h.ctx);
    const screen = lastMainMenuScreen(h.screens);
    assert.match(screen, /Team Fireworks · Current/);
    assert.match(screen, /Authentication unavailable/);
    assert.equal(h.statuses.get("usage"), "auth unavailable");
    assert.deepEqual(h.settings.state().settings.selectedTargets, selectedTargets);
    assert.deepEqual(h.requests, []);
  } finally {
    await shutdownMockPi(h.mock, h.ctx);
    h.fetch.mockRestore();
  }
});

// ---------------------------------------------------------------------------
// Finding 3: menu result selection must distinguish accounts by identity.
// ---------------------------------------------------------------------------

const zaiAliasId = "example-provider-team";
const zaiOrigin = "https://open.bigmodel.cn";
const zaiBuiltinId = "zai-coding-cn";
const zaiAliasModel: PiModel = {
  id: "example-model",
  name: "Example model",
  provider: zaiAliasId,
  baseUrl: `${zaiOrigin}/api/coding/paas/v4`,
  api: "openai-completions",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 128_000,
};
const zaiAliasKey = "synthetic-zai-alias-key";
const zaiBuiltinKey = "synthetic-zai-builtin-key";

function zaiTwoAccountHarness() {
  const model = zaiAliasModel;
  const registry = {
    find: vi.fn((provider: string, id: string) => (provider === model.provider && id === model.id ? model : undefined)),
    getAvailable: (): PiModel[] => [model],
    getAll: (): PiModel[] => [model, { ...model, provider: zaiBuiltinId, id: "example-model-built-in" }],
    getProvider: vi.fn((provider: string) =>
      provider === zaiAliasId
        ? { baseUrl: model.baseUrl }
        : provider === zaiBuiltinId
          ? { baseUrl: model.baseUrl }
          : undefined,
    ),
    getProviderAuth: vi.fn(async (provider: string) => {
      if (provider === zaiAliasId) return { auth: { apiKey: zaiAliasKey } };
      if (provider === zaiBuiltinId) return { auth: { apiKey: zaiBuiltinKey } };
      return undefined;
    }),
    getApiKeyAndHeaders: vi.fn(async (candidate: PiModel) => ({
      ok: true as const,
      apiKey: candidate.provider === zaiAliasId ? zaiAliasKey : zaiBuiltinKey,
    })),
    getProviderAuthStatus: (provider: string) => ({
      configured: provider === zaiAliasId || provider === zaiBuiltinId,
      source: "synthetic",
      label: "synthetic",
    }),
    getProviderDisplayName: (provider: string) => (provider === zaiAliasId ? "Secondary Account" : provider),
  };
  const requests: Array<{ url: string; authorization: string | null }> = [];
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get("Authorization");
    requests.push({ url, authorization });
    const alias = authorization === zaiAliasKey;
    const percentage = alias ? 13 : 50;
    return Response.json(
      url.endsWith("/subscription/list")
        ? { code: 200, success: true, data: [] }
        : {
            code: 200,
            success: true,
            data: {
              limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage }],
            },
          },
    );
  });
  const screens: string[] = [];
  const menuSelections: string[] = [];
  const context = createMockContext({
    hasUI: true,
    mode: "rpc",
    model,
    select: async (title: string, options: string[]) => {
      screens.push(title);
      const next = menuSelections.shift();
      if (next !== undefined && options.includes(next)) return next;
      return options.includes("Close") ? "Close" : undefined;
    },
    modelRegistry: registry,
  });
  Object.defineProperty(context.ctx, "model", { get: () => model });
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => undefined });
  const command = mock.commands.get("usage");
  assert.ok(command);
  return { ...context, requests, fetch, screens, menuSelections, mock, command, model };
}

function lastMainMenuScreen(screens: string[]): string {
  const screen = screens.filter((rendered) => rendered.startsWith("Provider usage")).at(-1);
  assert.ok(screen);
  return screen;
}

test("viewing the built-in adapter from /usage shows the built-in account while an alias is selected", async () => {
  const h = zaiTwoAccountHarness();
  try {
    h.menuSelections.push("View another configured provider…", zaiBuiltinId, "Close");
    await h.command.handler("", h.ctx);
    const screen = lastMainMenuScreen(h.screens);
    assert.match(screen, /50% left/);
    assert.doesNotMatch(screen, /87% left/);
    assert.match(screen, /zai-coding-cn/);
    assert.ok(h.requests.some((request) => request.authorization === zaiBuiltinKey));
  } finally {
    await shutdownMockPi(h.mock, h.ctx);
    h.fetch.mockRestore();
  }
});

test("the all-provider /usage view keeps the alias and built-in rows distinct", async () => {
  const h = zaiTwoAccountHarness();
  try {
    h.menuSelections.push("View all configured providers…", "Close");
    await h.command.handler("", h.ctx);
    const screen = lastMainMenuScreen(h.screens);
    assert.match(screen, /87% left/);
    assert.match(screen, /50% left/);
  } finally {
    await shutdownMockPi(h.mock, h.ctx);
    h.fetch.mockRestore();
  }
});

// ---------------------------------------------------------------------------
// Review round 2: a committed OpenAI policy change must clean up the selected
// alias's visible status exactly like the built-in id — cancelling the applying
// refresh must not leave the previous policy's companion report visible.
// ---------------------------------------------------------------------------

const companionCodexAccess = () =>
  `e30.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "alias-companion-account" } })).toString("base64url")}.sig`;
const companionApps = {
  items: [
    {
      id: "synthetic-alias-client",
      allowed_usage_percent: 100,
      windows: [{ used_percent: 10, limit_window_seconds: 604_800, reset_at: 2_000_000_000 }],
    },
  ],
};
const companionPlan = {
  rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 18_000, reset_at: 1_999_999_000 } },
};

test("a committed OpenAI policy change clears a selected alias's status, and a cancelled applying refresh cannot restore the old report", async () => {
  const h = openaiAliasContext({ mode: "tui" });
  const codexAccess = companionCodexAccess();
  const codexGrant = {
    type: "oauth",
    access: codexAccess,
    refresh: "synthetic-codex-refresh",
    accountId: "alias-companion-account",
    expires: Date.now() + 3_600_000,
  };
  h.registry.getProvider.mockImplementation((provider: string) => {
    if (provider === openaiAliasId || provider === "openai") return { baseUrl: h.model.baseUrl };
    if (provider === "openai-codex") return { baseUrl: "https://chatgpt.com/backend-api/codex" };
    return undefined;
  });
  h.registry.getProviderAuth.mockImplementation(async (provider: string) => {
    if (provider === openaiAliasId) return { source: "OAuth", auth: { apiKey: aliasGrant.access } };
    if (provider === "openai-codex") return { source: "OAuth", auth: { apiKey: codexAccess } };
    return undefined;
  });
  h.registry.getApiKeyAndHeaders.mockImplementation(async (candidate: PiModel) => ({
    ok: true as const,
    apiKey:
      candidate.provider === openaiAliasId
        ? aliasGrant.access
        : candidate.provider === "openai-codex"
          ? codexAccess
          : builtinGrant.access,
  }));
  h.registry.getAll = () => [
    h.model,
    { ...h.model, provider: "openai", id: "gpt-6.1-sol-built-in" },
    {
      ...h.model,
      provider: "openai-codex",
      id: "gpt-6.1-sol-codex",
      baseUrl: "https://chatgpt.com/backend-api/codex",
    },
  ];
  const { runtime } = memorySettingsRuntime();
  await runtime.update({ openaiUseCodexUsage: true });
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(
      async (input) =>
        new Response(
          JSON.stringify(
            String(input) === "https://chatgpt.com/backend-api/wham/usage/chatpass/apps"
              ? companionApps
              : companionPlan,
          ),
        ),
    );
  const setStatus = vi.spyOn(h.ctx.ui, "setStatus");
  const mock = createMockPi();
  usageExtension(mock.pi, {
    settingsRuntime: runtime,
    credentialReader: (id) => (id === openaiAliasId ? aliasGrant : id === "openai-codex" ? codexGrant : undefined),
  });
  const invalidated = new Set<string>();
  const off = mock.eventBus.on("usage:changed:v1", (event) => {
    const change = event as UsageChangedV1;
    if (change.reason === "invalidated") invalidated.add(change.providerId);
  });
  let stage = 0;
  let clearedAtCommit = false;
  let cancelledApplying = false;
  const titles: string[] = [];
  Object.assign(h.ctx.ui, {
    custom: async (factory: unknown) => {
      const harness = createTuiHarness({ width: 120, rows: 40, keybindings: getKeybindings() });
      let kitScreen = false;
      const running = harness.custom(async (...args) => {
        const component = await (factory as Parameters<typeof harness.custom>[0])(...args);
        kitScreen = "__piTuiKitScreen" in component && component.__piTuiKitScreen === true;
        return component;
      });
      try {
        await harness.waitForOpen();
        const text = harness.render().join("\n");
        if (kitScreen) {
          titles.push(text);
          if (stage === 0) {
            stage = 1;
            harness.send("\u001b[B"); // Settings is the second menu item.
            harness.send("\r");
          } else harness.send("\u0003"); // Close the menu after the cancelled refresh.
        } else if (text.includes("pi-usage Settings")) {
          for (let row = 0; row < 3; row++) harness.send("\u001b[B"); // openaiUseCodexUsage row.
          harness.send("\r"); // Toggle On → Off; the save commits durably.
          await vi.waitFor(() => assert.equal(runtime.get().settings.openaiUseCodexUsage, false));
          clearedAtCommit = h.statuses.get("usage") === undefined;
          harness.send("\u0003"); // Close settings; the menu revalidates under the new policy.
        } else if (text.includes("Applying usage settings")) {
          cancelledApplying = true;
          harness.send("\u0003"); // Cancel the applying refresh.
        }
        return await running;
      } finally {
        harness.dispose();
      }
    },
  });
  const command = mock.commands.get("usage");
  assert.ok(command);
  try {
    for (const handler of mock.events.get("session_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.match(h.statuses.get("usage") ?? "", /^chatgpt plan 80%/));
    await command.handler("", h.ctx);
    assert.equal(clearedAtCommit, true);
    assert.ok(invalidated.has(openaiAliasId), "the policy change did not invalidate the alias's usage");
    assert.ok(
      cancelledApplying,
      `settings flow stalled: ${JSON.stringify({ stage, titles, notifications: h.notifications })}`,
    );
    // The committed-policy cleanup cleared the alias's status: the previous policy's
    // companion report must never republish after the clear.
    const calls = setStatus.mock.calls;
    const lastPlan = calls.findIndex(([, text]) => text?.includes("80%"));
    assert.ok(lastPlan >= 0);
    const clearedAt = calls.findIndex((call, index) => index > lastPlan && call[1] === undefined);
    assert.ok(clearedAt > lastPlan, "the committed policy change did not clear the alias status");
    assert.ok(!calls.slice(clearedAt + 1).some(([, text]) => text?.includes("80%")));
    // The alias's own refresh loop restarts with the session's next turn.
    for (const handler of mock.events.get("turn_start") ?? []) await handler({}, h.ctx);
    await vi.waitFor(() => assert.equal(h.statuses.get("usage"), "chatgpt usage: web only"));
  } finally {
    off();
    await shutdownMockPi(mock, h.ctx);
    fetch.mockRestore();
  }
});
