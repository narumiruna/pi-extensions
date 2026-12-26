import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore, type OAuthCredential } from "@earendil-works/pi-ai";
import { type ExtensionContext, ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { AccountStore, InMemoryAccountStorageBackend, type StoredCredential } from "../src/account-store.js";
import type { AccountProviderAdapter } from "../src/oauth.js";
import { RUNTIME_FAIL_CLOSED_API_KEY, RuntimeAuthCoordinator, RuntimeProviderOverlay } from "../src/runtime-auth.js";
import { FileAccountStorageBackend } from "../src/storage.js";

const oauth = { type: "oauth" as const, access: "access-test", refresh: "refresh-test", expires: 2_000_000_000_000 };
const api = { type: "api_key" as const, key: "test-key" };
const bindingId = randomUUID();
const bound = { ...oauth, bindingId };

async function fixture(work: StoredCredential) {
  const store = new AccountStore(new InMemoryAccountStorageBackend());
  const write = (credential: StoredCredential) =>
    store.updateProvider("openai", () => ({ accounts: { work: credential, other: api } }));
  await write(work);
  const provider: AccountProviderAdapter = {
    id: "openai",
    displayName: "Test",
    runtimeAuthMode: "api-key",
    supportsApiKey: true,
    requiresApiKeyBridge: false,
    oauth: {
      login: async () => oauth,
      refresh: async () => oauth,
      toAuth: async (credential) => ({ apiKey: credential.access }),
    },
  };
  const applied: string[] = [];
  const configs = new Map<string, Record<string, unknown>>();
  const registry = {
    setRuntimeApiKey: (_: string, key: string) => applied.push(key),
    removeRuntimeApiKey: () => {},
    getApiKeyForProvider: async () => applied.at(-1),
    getRegisteredProviderConfig: (id: string) => configs.get(id),
    registerProvider: (id: string, config: Record<string, unknown>) => configs.set(id, { ...config }),
    unregisterProvider: (id: string) => configs.delete(id),
    getAll: () => [{ provider: "openai", id: "chat", headers: { nested: "value" } }],
    getApiKeyAndHeaders: async () => ({ ok: true, apiKey: applied.at(-1) }),
  };
  const ctx = { sessionManager: {}, modelRegistry: registry } as unknown as ExtensionContext;
  const coordinator = new RuntimeAuthCoordinator({} as never, provider);
  const activate = (expected: string = bindingId) =>
    coordinator.ensureActive(ctx, store, "work", 1, undefined, expected);
  return { store, write, provider, applied, configs, registry, ctx, coordinator, activate };
}

test("trusted OAuth refresh retains the locked binding across fresh objects, never sending it to adapters or offers", async () => {
  const { provider, coordinator, store, ctx, activate } = await fixture({ ...bound, expires: 1 });
  const inputs: OAuthCredential[] = [];
  provider.oauth.refresh = async (current) => {
    inputs.push(current);
    return { ...oauth, access: `${current.access}-new`, bindingId: randomUUID(), expires: 100 };
  };
  provider.oauth.toAuth = async (current) => {
    inputs.push(current);
    return { apiKey: current.access };
  };
  for (const access of ["access-test-new", "access-test-new-new"]) {
    const result = await activate();
    assert.equal(result.status, "active");
    const state = await store.readProviderAsync("openai");
    assert.equal(state.accounts.work.access, access);
    assert.equal(state.accounts.work.bindingId, bindingId);
    assert.equal(state.accounts.other.bindingId, undefined);
    assert.equal(coordinator.verifiedCredential(ctx, "work"), undefined);
    coordinator.publishCredentialOffer(ctx, result, coordinator.getAppliedAuthIdentity(ctx, result));
    assert.equal(coordinator.verifiedCredential(ctx, "work")?.bindingId, bindingId);
    coordinator.offerCredential({
      session: ctx.sessionManager,
      provider: "openai",
      offer: (credential: OAuthCredential) => inputs.push(credential),
    });
  }
  assert.equal(inputs.length, 6);
  for (const input of inputs) assert.equal(Object.hasOwn(input, "bindingId"), false);
});

test("ordinary refresh cannot mint a binding for legacy records, even from adapter output", async () => {
  const { provider, coordinator, store, ctx } = await fixture({ ...oauth, expires: 1 });
  provider.oauth.refresh = async () => bound;
  const result = await coordinator.ensureActive(ctx, store, "work", 1);
  assert.equal(result.status, "active");
  assert.equal((await store.readProviderAsync("openai")).accounts.work.bindingId, undefined);
});

for (const credential of [api, oauth]) {
  test(`${credential.type}: verified credentials are private, defensive and scoped to a successful publication`, async () => {
    const work = { ...credential, bindingId, metadata: { nested: 1 } };
    const { ctx, coordinator, activate, store, write } = await fixture(work);
    const result = await activate();
    assert.equal(result.status, "active");
    assert.equal(coordinator.verifiedCredential(ctx, "work"), undefined);
    coordinator.publishCredentialOffer(ctx, result, coordinator.getAppliedAuthIdentity(ctx, result));
    assert.equal(coordinator.verifiedCredential(ctx, "other"), undefined);
    assert.equal(coordinator.verifiedCredential({ ...ctx, sessionManager: {} } as ExtensionContext, "work"), undefined);
    const verified = coordinator.verifiedCredential(ctx, "work");
    assert.deepEqual(verified, work);
    (verified.metadata as { nested: number }).nested = 2;
    assert.deepEqual(coordinator.verifiedCredential(ctx, "work"), work);
    assert.equal(await store.ensureBinding("openai", "work", work), bindingId);
    await write({ ...work, bindingId: randomUUID() });
    const retry = activate();
    assert.equal(coordinator.verifiedCredential(ctx, "work"), undefined);
    assert.equal((await retry).status, "error");
    assert.equal(coordinator.verifiedCredential(ctx, "work"), undefined);
  });
}

test("a pin rejects missing, malformed, mismatched and default credentials without refresh or fallback", async () => {
  const { store, ctx, coordinator, provider, applied, activate, write } = await fixture({ ...oauth, expires: 1 });
  let called = false;
  provider.oauth.refresh = async () => {
    called = true;
    return oauth;
  };
  assert.equal((await activate()).status, "error");
  assert.equal(store.read().providers.openai.accounts.work.bindingId, undefined);
  await write({ ...bound, expires: 1 });
  assert.equal((await activate("invalid")).status, "error");
  assert.equal((await activate(randomUUID())).status, "error");
  assert.equal((await coordinator.ensureActive(ctx, store, null, 1, undefined, bindingId)).status, "error");
  assert.equal(called, false);
  assert.deepEqual(new Set(applied), new Set([RUNTIME_FAIL_CLOSED_API_KEY]));
});

test("two independent stores refresh one pinned credential once and both use the new token", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-account-refresh-"));
  const file = join(dir, "pi-accounts.json");
  try {
    const expired = { ...bound, expires: 1 };
    const first = new AccountStore(new FileAccountStorageBackend(file));
    const second = new AccountStore(new FileAccountStorageBackend(file));
    await first.updateProvider("openai", () => ({ accounts: { work: expired } }));
    const bothRead = Promise.withResolvers<void>();
    let reads = 0;
    let refreshes = 0;
    const run = async (store: AccountStore) => {
      const { provider, ctx, coordinator, applied } = await fixture(expired);
      const read = store.readProviderAsync.bind(store);
      store.readProviderAsync = async (...args) => {
        const snapshot = await read(...args);
        if (++reads === 2) bothRead.resolve();
        await bothRead.promise;
        return snapshot;
      };
      provider.oauth.refresh = async () => ({ ...oauth, access: `refreshed-${++refreshes}` });
      const result = await coordinator.ensureActive(ctx, store, "work", 1, undefined, bindingId);
      assert.equal(result.status, "active");
      assert.deepEqual(applied, ["refreshed-1"]);
    };
    await Promise.all([run(first), run(second)]);
    assert.equal(refreshes, 1);
    assert.equal(first.read().providers.openai.accounts.work.bindingId, bindingId);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a cancelled late refresh cannot write back or publish its result", async () => {
  const { store, provider, ctx, coordinator, applied } = await fixture({ ...bound, expires: 1 });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  provider.oauth.refresh = async () => {
    started.resolve();
    await release.promise;
    return { ...oauth, access: "late" };
  };
  const controller = new AbortController();
  const pending = coordinator.ensureActive(ctx, store, "work", 1, controller.signal, bindingId);
  await started.promise;
  controller.abort();
  release.resolve();
  assert.equal((await pending).status, "error");
  assert.equal(store.read().providers.openai.accounts.work.access, oauth.access);
  assert.equal(store.read().providers.openai.accounts.work.bindingId, bindingId);
  assert.equal(coordinator.verifiedCredential(ctx, "work"), undefined);
  assert.deepEqual(applied, [RUNTIME_FAIL_CLOSED_API_KEY]);
});

test("a replacement between initial read and locked refresh cannot be refreshed or activated", async () => {
  const { store, provider, activate, applied, write } = await fixture({ ...bound, expires: 1 });
  const replacement = { ...bound, access: "replacement", bindingId: randomUUID(), expires: 1 };
  const update = store.updateProviderAsync.bind(store);
  store.updateProviderAsync = async (...args) => {
    store.updateProviderAsync = update;
    await write(replacement);
    return update(...args);
  };
  let refreshed = false;
  provider.oauth.refresh = async (current) => {
    refreshed = true;
    return { ...current, expires: oauth.expires };
  };
  assert.equal((await activate()).status, "error");
  assert.equal(refreshed, false);
  assert.equal(store.read().providers.openai.accounts.work.bindingId, replacement.bindingId);
  assert.deepEqual(applied, [RUNTIME_FAIL_CLOSED_API_KEY]);
});

for (const fail of [true, false]) {
  test(`replacement during ${fail ? "failed" : "successful"} OAuth conversion cannot redirect a retry`, async () => {
    const { provider, activate, applied, write } = await fixture(bound);
    const converted: string[] = [];
    provider.oauth.toAuth = async (current) => {
      converted.push(current.access);
      if (converted.length === 1) {
        await write({ ...bound, bindingId: randomUUID(), access: "replacement" });
        if (fail) throw new Error("conversion failed");
      }
      return { apiKey: current.access };
    };
    assert.equal((await activate()).status, "error");
    assert.deepEqual(converted, [oauth.access]);
    assert.deepEqual(applied, [RUNTIME_FAIL_CLOSED_API_KEY]);
  });
}

test("an intervening refresh of the pinned binding retries with the new token", async () => {
  const { provider, activate, applied, write } = await fixture(bound);
  provider.oauth.toAuth = async (current) => {
    if (current.access === oauth.access) await write({ ...bound, access: "rotated" });
    return { apiKey: current.access };
  };
  assert.equal((await activate()).status, "active");
  assert.deepEqual(applied, ["rotated"]);
});

test("a replacement while validating effective model auth fails closed before publication", async () => {
  const { registry, ctx, coordinator, activate, applied, write } = await fixture(bound);
  registry.getApiKeyAndHeaders = async () => {
    await write({ ...bound, bindingId: randomUUID() });
    return { ok: true, apiKey: applied.at(-1) };
  };
  assert.equal((await activate()).status, "error");
  assert.equal(coordinator.verifiedCredential(ctx, "work"), undefined);
  assert.equal(applied.at(-1), RUNTIME_FAIL_CLOSED_API_KEY);
});

test("failed Kimi overlay replacement cleans up the restored bearer before default authentication", async () => {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  try {
    const registry = new ModelRegistry(runtime);
    const { store, provider } = await fixture(bound);
    const id = "kimi-coding";
    const second = { ...bound, access: "second", bindingId: randomUUID() };
    await store.updateProvider(id, () => ({ accounts: { first: bound, second } }));
    const ctx = { sessionManager: {}, modelRegistry: registry } as ExtensionContext;
    const coordinator = new RuntimeAuthCoordinator({} as never, {
      ...provider,
      id,
      runtimeAuthMode: "authorization-header",
      oauth: { ...provider.oauth, toAuth: async (value) => ({ headers: { Authorization: `Bearer ${value.access}` } }) },
    });
    const sync = (name: string | null) => coordinator.ensureActive(ctx, store, name, 1);
    assert.equal((await sync("first")).status, "active");
    const before = registry.getRegisteredProviderConfig(id);
    assert.equal(before?.headers?.Authorization, `Bearer ${bound.access}`);
    const register = registry.registerProvider.bind(registry);
    let restored = false;
    Object.assign(registry, {
      registerProvider: (name: string, config: NonNullable<typeof before>) => {
        if (config.headers?.Authorization === "Bearer second") throw new Error("rejected");
        register(name, config);
        restored =
          registry.getRegisteredProviderConfig(id) !== before &&
          config.headers?.Authorization === `Bearer ${bound.access}`;
      },
    });
    assert.equal((await sync("second")).status, "error");
    assert.equal(restored, true);
    assert.equal((await sync(null)).status, "inactive");
    assert.equal(registry.getRegisteredProviderConfig(id), undefined);
  } finally {
    await runtime.dispose();
  }
});

test("an unchanged Codex bridge keeps the Pi registry reference stable", async () => {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  try {
    const registry = new ModelRegistry(runtime);
    const { store, provider } = await fixture(bound);
    const id = "openai-codex";
    await store.updateProvider(id, () => ({ accounts: { work: bound } }));
    const ctx = { sessionManager: {}, modelRegistry: registry } as ExtensionContext;
    const coordinator = new RuntimeAuthCoordinator({} as never, { ...provider, id, requiresApiKeyBridge: true });
    const sync = () => coordinator.ensureActive(ctx, store, "work", 1, undefined, bindingId);
    assert.equal((await sync()).status, "active");
    const config = registry.getRegisteredProviderConfig(id);
    assert.ok(config);
    assert.equal((await sync()).status, "active");
    assert.equal(registry.getRegisteredProviderConfig(id), config);
    assert.equal(coordinator.ownsProviderConfig(ctx), true);
    registry.registerProvider(id, { ...config });
    assert.equal(coordinator.ownsProviderConfig(ctx), false);
    await coordinator.clear(ctx);
    assert.ok(registry.getRegisteredProviderConfig(id));
  } finally {
    await runtime.dispose();
  }
});

test("nested overlay data compares by value; actual endpoint, header or model changes replace the registration", async () => {
  const { ctx, configs, provider } = await fixture(bound);
  const overlay = new RuntimeProviderOverlay(provider, "unused");
  const apply = (baseUrl: string, header: string, models = ["chat"]) => {
    overlay.apply(ctx, overlay.beginOperation(), { baseUrl, headers: { Test: header } }, models);
    return configs.get("openai");
  };
  const first = apply("https://one.invalid", "one");
  assert.ok(first);
  assert.equal(apply("https://one.invalid", "one"), first);
  const second = apply("https://two.invalid", "one");
  assert.notEqual(second, first);
  const third = apply("https://two.invalid", "two");
  assert.notEqual(third, second);
  assert.notEqual(apply("https://two.invalid", "two", []), third);
});

test("a native extension registration cannot be taken over by an overlay", async () => {
  const { ctx, coordinator, provider, registry, configs, activate } = await fixture(bound);
  provider.requiresApiKeyBridge = true;
  const native = { id: "openai" };
  Object.assign(registry, { getRegisteredNativeProvider: () => native });
  assert.equal(coordinator.ownsProviderConfig(ctx), false);
  assert.equal((await activate()).status, "error");
  assert.equal(configs.size, 0);
});

test("existing or externally changed provider configurations never belong exclusively to pi-accounts", async () => {
  const { ctx, provider, coordinator, configs, activate } = await fixture(bound);
  assert.equal(coordinator.ownsProviderConfig(ctx), true);
  provider.requiresApiKeyBridge = true;
  const guard = () => {};
  configs.set("openai", { headers: { existing: "true" }, streamSimple: guard });
  assert.equal((await activate()).status, "active");
  assert.equal(coordinator.ownsProviderConfig(ctx), false);
  assert.equal(configs.get("openai")?.streamSimple, guard);
  await coordinator.clear(ctx);
  assert.equal(configs.get("openai")?.streamSimple, guard);
  configs.clear();
  provider.oauth.toAuth = async (credential) => ({ apiKey: credential.access, headers: { Test: "one" } });
  assert.equal((await activate()).status, "active");
  assert.equal(coordinator.ownsProviderConfig(ctx), true);
  const headers = configs.get("openai")?.headers as Record<string, string>;
  headers.Test = "external";
  assert.equal(coordinator.ownsProviderConfig(ctx), false);
  assert.equal((await activate()).status, "error");
});
