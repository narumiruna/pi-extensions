import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore, lazyStream } from "@earendil-works/pi-ai";
import { ModelRegistry, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { AccountStore, newAccountBinding, type StoredCredential } from "../src/account-store.js";
import childAuth from "../src/child-auth.js";

const provider = "openai";
const model = "gpt-4o";
const key = "test-child-inherited";
const work = newAccountBinding({ type: "api_key", key });
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.unstubAllEnvs();
});

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pi-child-auth-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", root);
  vi.stubEnv("OPENAI_API_KEY", "test-native-login");
  vi.stubEnv("PI_ACCOUNT", "personal");
  const store = new AccountStore();
  const save = async (value?: StoredCredential) => {
    await store.updateProvider(provider, () => ({
      active: "personal",
      accounts: { personal: { type: "api_key", key: "test-personal" }, ...(value ? { work: value } : {}) },
    }));
  };
  await save(work);
  const rt = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
  });
  const registry = new ModelRegistry(rt);
  const base = registry.getProvider(provider);
  const selected = registry.find(provider, model);
  assert.ok(base && selected);
  const sent: string[] = [];
  // Observe only the final provider boundary. Pi still resolves real runtime
  // credentials, transforms headers, and dispatches to the registered stream.
  vi.spyOn(registry, "getProvider").mockReturnValue({
    ...base,
    streamSimple(target, _context, options) {
      return lazyStream(target, async () => {
        sent.push(options?.apiKey ?? "none");
        throw new Error("offline transport");
      });
    },
  });
  const mock = createMockPi();
  Object.assign(mock.pi, { getCommands: () => [] });
  const session = SessionManager.inMemory(root);
  const { ctx } = createMockContext({ model: selected, modelRegistry: registry, sessionManager: session });
  childAuth(mock.pi);
  assert.equal(mock.tools.length, 0);
  assert.equal(mock.commands.size, 0);
  const emit = async (event: string) => {
    for (const handler of mock.events.get(event) ?? []) await handler({}, ctx);
  };
  await emit("session_start");
  cleanup.push(async () => {
    await emit("session_shutdown");
    rt.dispose();
    rmSync(root, { recursive: true, force: true });
  });
  const ready = () =>
    new Promise<boolean>((resolve) =>
      mock.rawPi.events.emit("accounts:child-activate:v1", {
        session,
        provider,
        model,
        binding: { version: 1, name: "work", bindingId: work.bindingId },
        signal: new AbortController().signal,
        offer: resolve,
      }),
    );
  const request = async (before?: () => Promise<void>, signal?: AbortSignal) => {
    const reply = await rt
      .streamSimple(
        selected,
        { messages: [] },
        {
          signal,
          transformHeaders: async (headers) => {
            await before?.();
            return headers;
          },
        },
      )
      .result();
    return reply.errorMessage;
  };
  return { sent, store, save, request, ready, registry, rt, emit };
}

test("child auth checks every dispatch, including retries after readiness and manual same-key replacement", async () => {
  const f = await fixture();
  assert.equal(await f.ready(), true);
  assert.equal(await f.ready(), true);
  assert.match((await f.request()) ?? "", /offline transport/u);
  await f.save(work);
  await f.request();
  const failure = await f.request(async () => f.save(newAccountBinding(work)));
  assert.match(failure ?? "", /inherited Pi account/u);
  assert.ok(!failure?.includes(key));
  await f.request();
  assert.deepEqual(f.sent, [key, key]);
});

for (const change of [
  "delete",
  "recreate",
  "cancel",
  "replace during verification",
  "wrong runtime",
  "late key change",
  "late provider change",
] as const) {
  test(`child provider does not dispatch on ${change}`, async () => {
    const f = await fixture();
    assert.equal(await f.ready(), true);
    const controller = new AbortController();
    if (change === "delete" || change === "recreate") await f.save();
    if (change === "recreate") await f.save(newAccountBinding({ type: "api_key", key: "test-replacement" }));
    if (change === "wrong runtime") await f.rt.setRuntimeApiKey(provider, "test-foreign");
    if (change === "replace during verification") {
      const original = f.registry.getApiKeyAndHeaders.bind(f.registry);
      vi.spyOn(f.registry, "getApiKeyAndHeaders").mockImplementationOnce(async (target) => {
        const result = await original(target);
        await f.save(newAccountBinding(work));
        return result;
      });
    }
    await f.request(async () => {
      if (change === "cancel") controller.abort();
      if (change === "late key change") await f.rt.setRuntimeApiKey(provider, "test-foreign");
      if (change === "late provider change") f.registry.registerProvider(provider, { name: "non-owner" });
    }, controller.signal);
    assert.deepEqual(f.sent, []);
  });
}

test("a conflicting Authorization on the final resolution never reaches the transport", async () => {
  const f = await fixture();
  assert.equal(await f.ready(), true);
  const original = f.registry.getApiKeyAndHeaders.bind(f.registry);
  let selectedResolutions = 0;
  vi.spyOn(f.registry, "getApiKeyAndHeaders").mockImplementation(async (target) => {
    const auth = await original(target);
    if (target.id !== model || ++selectedResolutions === 1) return auth;
    return { ...auth, headers: { Authorization: "Bearer test-foreign" } };
  });
  await f.request();
  assert.equal(selectedResolutions, 2);
  assert.deepEqual(f.sent, []);
});

test("a child with a missing ID never backfills, even if storage and environment select another account", async () => {
  const f = await fixture();
  await f.save({ type: "api_key", key });
  assert.equal(await f.ready(), false);
  assert.equal((await f.store.readProviderAsync(provider)).accounts.work?.bindingId, undefined);
  assert.deepEqual(f.sent, []);
});
