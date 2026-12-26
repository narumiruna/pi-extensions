import assert from "node:assert/strict";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { initTheme, ModelRegistry, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { beforeAll, onTestFinished, test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { AccountStore, InMemoryAccountStorageBackend, isBindingId, newAccountBinding } from "../src/account-store.js";
import accountsExtension from "../src/accounts.js";
import type { AccountsChildBindingReply } from "../src/accounts-protocol.js";
import type { AccountProviderAdapter } from "../src/oauth.js";
import { isolateAccountEnvironment } from "./isolate-account-environment.js";

isolateAccountEnvironment();
beforeAll(() => initTheme("dark", false));
const channel = "accounts:child-binding:v1";
const oauth = { type: "oauth" as const, access: "test-access", refresh: "test-refresh", expires: 2_000_000_000_000 };
const api = { type: "api_key" as const, key: "test-key" };
const openai: AccountProviderAdapter = {
  id: "openai",
  displayName: "OpenAI",
  supportsApiKey: true,
  requiresApiKeyBridge: false,
  runtimeAuthMode: "api-key",
  oauth: {
    login: async () => oauth,
    refresh: async () => oauth,
    toAuth: async (credential) => ({ apiKey: credential.access }),
  },
};

async function fixture(providers = [openai]) {
  const mock = createMockPi();
  const store = new AccountStore(new InMemoryAccountStorageBackend());
  for (const { id } of providers) {
    await store.updateProvider(id, () => ({ active: "work", accounts: { work: oauth, other: api } }));
  }
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  const registry = new ModelRegistry(runtime);
  const session = SessionManager.inMemory(process.cwd());
  const sessionId = session.getSessionId();
  const choices: string[] = [];
  const inputs: string[] = [];
  const { ctx } = createMockContext({
    mode: "rpc",
    model: registry.getAll().find((model) => model.provider === providers[0].id),
    modelRegistry: registry,
    sessionManager: session,
    select: async () => choices.shift(),
    input: async () => inputs.shift(),
  });
  accountsExtension(mock.pi, { store, providers });
  const start = () => mock.events.get("session_start")?.[0]?.({}, ctx);
  const stop = () => mock.events.get("session_shutdown")?.[0]?.({}, ctx);
  onTestFinished(async () => {
    await stop();
    await runtime.dispose();
  });
  const query = (provider: string = providers[0].id, extra: object = {}) => {
    const offers: Promise<AccountsChildBindingReply>[] = [];
    mock.eventBus.emit(channel, {
      session,
      sessionId,
      provider,
      signal: new AbortController().signal,
      offer: (pending: Promise<AccountsChildBindingReply>) => offers.push(pending),
      ...extra,
    });
    assert.equal(offers.length, 1);
    assert.ok(offers[0] instanceof Promise);
    return offers[0];
  };
  const menu = (selections: string[], values: string[] = []) => {
    choices.push(...selections);
    inputs.push(...values);
    return mock.commands.get("accounts")?.handler("", ctx);
  };
  return { mock, store, runtime, registry, session, sessionId, start, stop, query, menu };
}

function bound(reply: AccountsChildBindingReply, name: string) {
  assert.equal(reply.status, "bound");
  const { bindingId } = reply.binding;
  assert.ok(isBindingId(bindingId));
  assert.deepEqual(reply, {
    status: "bound",
    binding: { version: 1, name, bindingId },
    current: reply.current,
    refresh: reply.refresh,
  });
  assert.equal(reply.current(), true);
  return reply;
}

test("concurrent snapshots pin one legacy ID; /accounts and resume use the session, not the new-session default", async () => {
  const { start, query, menu, store } = await fixture();
  await start();
  const [a, b] = await Promise.all([query(), query()]);
  const work = bound(a, "work");
  assert.equal(bound(b, "work").binding.bindingId, work.binding.bindingId);
  assert.equal(store.read().providers.openai.accounts.work.bindingId, work.binding.bindingId);
  assert.equal(store.read().providers.openai.accounts.other.bindingId, undefined);
  await menu(["Switch OpenAI account", "other"]);
  assert.equal(work.current(), false);
  const other = bound(await query(), "other");
  assert.equal(store.read().providers.openai.active, "work");
  await start();
  assert.equal(other.current(), false);
  assert.deepEqual(bound(await query(), "other").binding, other.binding);
});

test("child renewal stays pinned after a parent switch and never follows a same-name replacement", async () => {
  let calls = 0;
  const { start, query, menu, store, registry, stop } = await fixture([
    {
      ...openai,
      oauth: {
        ...openai.oauth,
        refresh: async (value) => {
          calls++;
          assert.equal(Object.hasOwn(value, "bindingId"), false);
          return { ...oauth, access: "renewed", refresh: "rotated" };
        },
      },
    },
  ]);
  await start();
  const reply = bound(await query(), "work");
  await menu(["Switch OpenAI account", "other"]);
  const expire = async (bindingId: string) =>
    store.updateProvider("openai", (state) => ({
      ...state,
      accounts: { ...state.accounts, work: { ...oauth, bindingId, expires: 1 } },
    }));
  await expire(reply.binding.bindingId);
  assert.deepEqual(await Promise.all([reply.refresh(), reply.refresh()]), [true, true]);
  assert.equal(calls, 1);
  assert.equal(await registry.getApiKeyForProvider("openai"), api.key);
  const saved = store.read().providers.openai.accounts.work;
  assert.equal(saved.bindingId, reply.binding.bindingId);
  assert.equal(saved.refresh, "rotated");
  await expire(newAccountBinding(oauth).bindingId);
  assert.equal(await reply.refresh(), false);
  assert.equal(calls, 1);
  await stop();
  assert.equal(await reply.refresh(), false);
});

test("session shutdown preserves the result of an accepted child renewal but refuses new requests", async () => {
  const started = Promise.withResolvers<void>();
  const grant = Promise.withResolvers<void>();
  const { start, query, store, stop } = await fixture([
    {
      ...openai,
      oauth: {
        ...openai.oauth,
        refresh: async () => {
          started.resolve();
          await grant.promise;
          return { ...oauth, refresh: "rotated" };
        },
      },
    },
  ]);
  await start();
  const reply = bound(await query(), "work");
  await store.updateProvider("openai", (state) => ({
    ...state,
    accounts: { ...state.accounts, work: { ...oauth, bindingId: reply.binding.bindingId, expires: 1 } },
  }));
  const renewal = reply.refresh();
  await started.promise;
  await stop();
  grant.resolve();
  assert.equal(await renewal, true);
  const saved = store.read().providers.openai.accounts.work;
  assert.equal(saved.bindingId, reply.binding.bindingId);
  assert.equal(saved.refresh, "rotated");
  assert.equal(await reply.refresh(), false);
});

for (const method of ["Login new account", "Add API key account"]) {
  test(`${method} rotates the ID on identical manual saves`, async () => {
    const { start, query, menu, store } = await fixture();
    await start();
    const save = async () => {
      await menu([method, "OpenAI"], method === "Login new account" ? ["saved"] : ["saved", api.key]);
      const id = store.read().providers.openai.accounts.saved.bindingId;
      assert.ok(isBindingId(id));
      assert.equal(bound(await query(), "saved").binding.bindingId, id);
      return id;
    };
    assert.notEqual(await save(), await save());
  });
}

test("PI_ACCOUNT overrides the session selection; unknown and invalid overrides never fall back", async () => {
  const { start, query, session, sessionId } = await fixture();
  session.appendCustomEntry("pi-accounts-selection", { version: 1, sessionId, providers: { openai: null } });
  process.env.PI_ACCOUNT = "other";
  await start();
  bound(await query(), "other");
  for (const name of ["missing", "default"]) {
    process.env.PI_ACCOUNT = name;
    await start();
    assert.deepEqual(await query(), { status: "blocked" });
  }
});

test("a missing selection or failed store read is not a builtin selection", async () => {
  const { start, store, query, session, sessionId } = await fixture();
  session.appendCustomEntry("pi-accounts-selection", { version: 2, sessionId });
  await start();
  assert.deepEqual(await query(), { status: "blocked" });
  process.env.PI_ACCOUNT = "other";
  await start();
  bound(await query(), "other");
  await store.writeRawForTest(oauth.refresh);
  await start();
  assert.deepEqual(await query(), { status: "blocked" });
});

test("pre-abort prevents a backfill and abort or shutdown invalidates an offered binding", async () => {
  const { start, query, store, stop } = await fixture();
  await start();
  assert.deepEqual(await query("openai", { signal: AbortSignal.abort(new Error(oauth.refresh)) }), {
    status: "blocked",
  });
  assert.equal(store.read().providers.openai.accounts.work.bindingId, undefined);
  const controller = new AbortController();
  const cancelled = bound(await query("openai", { signal: controller.signal }), "work");
  controller.abort();
  assert.equal(cancelled.current(), false);
  const stopped = bound(await query(), "work");
  await stop();
  assert.equal(stopped.current(), false);
});

test("only exact sessions can confirm builtin selection; registered providers and runtime keys stay guarded", async () => {
  const { sessionId, session, query, start, runtime, registry, menu, stop } = await fixture();
  assert.deepEqual(await query(), { status: "blocked" });
  await start();
  assert.deepEqual(await query("unmanaged"), { status: "unmanaged" });
  assert.deepEqual(await query("openai", { sessionId: "wrong" }), { status: "blocked" });
  assert.deepEqual(await query("openai", { session: SessionManager.inMemory(process.cwd(), { id: sessionId }) }), {
    status: "blocked",
  });
  await menu(["Switch OpenAI account", "default"]);
  const builtin = await query();
  assert.equal(builtin.status, "builtin");
  assert.equal(builtin.current(), true);
  registry.registerProvider("openai", { headers: { External: "yes" } });
  assert.equal(builtin.current(), false);
  const attached = await query();
  assert.equal(attached.status, "builtin");
  assert.equal(attached.current(), true);
  await runtime.setRuntimeApiKey("openai", "not-portable");
  assert.equal(attached.current(), false);
  assert.deepEqual(await query(), { status: "blocked" });
  await stop();
  assert.equal(session.getSessionId(), sessionId);
  assert.deepEqual(await query(), { status: "blocked" });
});

test("malformed requests and hostile getters are ignored", async () => {
  const { mock, session, sessionId } = await fixture();
  let count = 0;
  const valid = { session, sessionId, provider: "openai", signal: new AbortController().signal, offer: () => count++ };
  for (const request of [
    null,
    [],
    { ...valid, session: [] },
    { ...valid, provider: "" },
    { ...valid, sessionId: 1 },
    { ...valid, signal: undefined },
    { ...valid, signal: {} },
    {
      ...valid,
      get session() {
        throw new Error(oauth.refresh);
      },
    },
  ]) {
    mock.eventBus.emit(channel, request);
  }
  assert.equal(count, 0);
});

function stalledProvider() {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const provider = {
    ...openai,
    oauth: {
      ...openai.oauth,
      async toAuth() {
        entered.resolve();
        await gate.promise;
        return { apiKey: oauth.access };
      },
    },
  };
  return { provider, entered: entered.promise, release: gate.resolve };
}

test("a query joins pending startup, can cancel independently, and can settle another detached provider", async () => {
  const { provider, entered, release } = stalledProvider();
  const { start, query, store } = await fixture([provider, { ...openai, id: "anthropic" }]);
  await store.updateProvider("anthropic", (state) => ({ ...state, active: "other" }));
  const startup = start();
  const pending = query();
  try {
    await entered;
    const controller = new AbortController();
    const cancelled = query("openai", { signal: controller.signal });
    controller.abort(new Error(oauth.refresh));
    assert.deepEqual(await cancelled, { status: "blocked" });
    bound(await query("anthropic"), "other");
    assert.equal(store.read().providers.openai.accounts.work.bindingId, undefined);
  } finally {
    release();
    await startup;
  }
  bound(await pending, "work");
});

test("a detached provider with an existing runtime override is not activated by the query", async () => {
  const { provider, entered, release } = stalledProvider();
  const { start, query, stop, runtime, registry } = await fixture([provider, { ...openai, id: "anthropic" }]);
  const startup = start();
  try {
    await entered;
    await runtime.setRuntimeApiKey("anthropic", "external");
    assert.deepEqual(await query("anthropic"), { status: "blocked" });
    assert.equal(await registry.getApiKeyForProvider("anthropic"), "external");
  } finally {
    await stop();
    release();
    await startup;
  }
});

for (const change of ["overwrite", "delete", "invalid", "exception"] as const) {
  test(`a store ${change} cannot replace a published credential or leak errors`, async () => {
    const { start, store, query } = await fixture();
    await start();
    bound(await query(), "work");
    if (change === "overwrite") {
      await store.updateProvider("openai", () => ({ accounts: { work: newAccountBinding(oauth) } }));
    } else if (change === "delete") {
      await store.updateProvider("openai", () => ({ accounts: {} }));
    } else if (change === "invalid") {
      await store.writeRawForTest(oauth.refresh);
    } else {
      store.ensureBinding = async () => {
        throw new Error(oauth.refresh);
      };
    }
    assert.deepEqual(await query(), { status: "blocked" });
  });
}

test("parallel admissions reverify a rotation once and retain the same binding", async () => {
  const { start, store, query, registry } = await fixture();
  await start();
  const { binding } = bound(await query(), "work");
  await store.updateProvider("openai", (state) => ({
    ...state,
    accounts: { ...state.accounts, work: { ...oauth, bindingId: binding.bindingId, access: "renewed-token" } },
  }));
  const replies = await Promise.all([query(), query(), query()]);
  assert.deepEqual(
    replies.map((reply) => reply.status),
    ["bound", "bound", "bound"],
  );
  for (const reply of replies) assert.deepEqual(bound(reply, "work").binding, binding);
  assert.equal(await registry.getApiKeyForProvider("openai"), "renewed-token");
});

test("missing and conflicting live auth block without overwriting the key or backfilling", async () => {
  const { start, query, registry, runtime, store } = await fixture();
  await start();
  await runtime.setRuntimeApiKey("openai", "external");
  assert.deepEqual(await query(), { status: "blocked" });
  assert.equal(await registry.getApiKeyForProvider("openai"), "external");
  await runtime.removeRuntimeApiKey("openai");
  assert.deepEqual(await query(), { status: "blocked" });
  assert.equal(store.read().providers.openai.accounts.work.bindingId, undefined);
});

test("Kimi matches the effective bearer header, not just its shared selector", async () => {
  const { start, query, registry } = await fixture([
    {
      ...openai,
      id: "kimi-coding",
      runtimeAuthMode: "authorization-header",
      oauth: { ...openai.oauth, toAuth: async (value) => ({ headers: { Authorization: `Bearer ${value.access}` } }) },
    },
  ]);
  await start();
  bound(await query(), "work");
  const resolve = registry.getApiKeyAndHeaders.bind(registry);
  registry.getApiKeyAndHeaders = async (model) => ({
    ...(await resolve(model)),
    headers: { Authorization: `Bearer ${oauth.access}`, authorization: `Bearer ${oauth.refresh}` },
  });
  assert.deepEqual(await query(), { status: "blocked" });
});

test("a stable owned Codex overlay is eligible, a replacement registration is not", async () => {
  const { start, query, registry } = await fixture([{ ...openai, id: "openai-codex", requiresApiKeyBridge: true }]);
  await start();
  const config = registry.getRegisteredProviderConfig("openai-codex");
  assert.ok(config);
  const reply = bound(await query(), "work");
  assert.equal(registry.getRegisteredProviderConfig("openai-codex"), config);
  registry.registerProvider("openai-codex", { ...config });
  assert.equal(reply.current(), false);
  assert.deepEqual(await query(), { status: "blocked" });
});

for (const change of ["selection", "shutdown", "abort", "runtime"] as const) {
  test(`${change} during binding invalidates the in-flight snapshot`, async () => {
    const { start, query, menu, store, stop, runtime } = await fixture();
    await start();
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const ensure = store.ensureBinding.bind(store);
    store.ensureBinding = async (...args) => {
      entered.resolve();
      await gate.promise;
      return ensure(...args);
    };
    const pending = query("openai", { signal: controller.signal });
    try {
      await entered.promise;
      if (change === "selection") {
        await menu(["Switch OpenAI account", "other"]);
        await menu(["Switch OpenAI account", "work"]);
      } else if (change === "shutdown") await stop();
      else if (change === "abort") controller.abort(new Error(api.key));
      else await runtime.setRuntimeApiKey("openai", "external");
      if (change === "abort" || change === "shutdown") assert.deepEqual(await pending, { status: "blocked" });
    } finally {
      gate.resolve();
    }
    assert.deepEqual(await pending, { status: "blocked" });
  });
}
