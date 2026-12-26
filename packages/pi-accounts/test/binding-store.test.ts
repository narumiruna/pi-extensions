import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import {
  ACCOUNTS_FILE,
  AccountStore,
  isBindingId,
  LEGACY_CODEX_ACCOUNTS_FILE,
  migrateLegacyCodexAccountsFile,
  newAccountBinding,
  type StoredCredential,
} from "../src/account-store.js";
import { FileAccountStorageBackend, InMemoryAccountStorageBackend } from "../src/storage.js";

const oauth = { type: "oauth" as const, access: "access-test", refresh: "refresh-test", expires: 2_000_000_000_000 };
const api = { type: "api_key" as const, key: "test-key" };

for (const credential of [oauth, api]) {
  test(`${credential.type}: manual saves always rotate the ID, including identical values and recreation`, async () => {
    const store = new AccountStore(new InMemoryAccountStorageBackend());
    const save = (work: StoredCredential) => store.updateProvider("openai", () => ({ accounts: { work } }));
    const first = newAccountBinding(credential);
    await save(first);
    const second = newAccountBinding(first);
    await save(second);
    await assert.rejects(store.ensureBinding("openai", "work", first));
    await store.updateProvider("openai", () => ({ accounts: {} }));
    await assert.rejects(store.ensureBinding("openai", "work", second));
    const third = newAccountBinding(credential);
    await save(third);
    await assert.rejects(store.ensureBinding("openai", "work", second));
    const ids = [first.bindingId, second.bindingId, third.bindingId];
    assert.ok(ids.every(isBindingId));
    assert.equal(new Set(ids).size, 3);
    assert.equal(Object.hasOwn(credential, "bindingId"), false);
  });

  test(`${credential.type}: a pre-binding writer's default save preserves the ID but whole-record replacement drops it`, async () => {
    const store = new AccountStore(new InMemoryAccountStorageBackend());
    const work = { ...credential, bindingId: randomUUID() };
    await store.updateProvider("openai", () => ({ accounts: { work } }));
    await store.updateProvider("openai", (state) => ({ ...state, active: "work" }));
    assert.equal(store.read().providers.openai.accounts.work.bindingId, work.bindingId);
    // The v1 writer saved the fresh login result, not a merge with the previous credential.
    await store.updateProvider("openai", (state) => ({ ...state, accounts: { ...state.accounts, work: credential } }));
    assert.equal(store.read().providers.openai.accounts.work.bindingId, undefined);
    await assert.rejects(store.ensureBinding("openai", "work", work));
    assert.equal(store.read().providers.openai.accounts.work.bindingId, undefined);
  });
}

test("independent stores backfill only the verified credential once and preserve v1 defaults and unknown data", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-account-binding-"));
  const file = join(dir, ACCOUNTS_FILE);
  try {
    const first = new AccountStore(new FileAccountStorageBackend(file));
    const second = new AccountStore(new FileAccountStorageBackend(file));
    const name = "__proto__";
    const expected = { ...oauth, extra: { a: 1, b: [2] } };
    const data = {
      version: 1 as const,
      future: 42,
      providers: {
        openai: { active: "other", extra: true, accounts: { [name]: expected, other: api } },
        anthropic: { accounts: { work: oauth } },
      },
    };
    await first.write(data);
    assert.equal((await first.readProviderAsync("openai")).accounts[name].bindingId, undefined);
    const bind = (store: AccountStore) => store.ensureBinding("openai", name, expected);
    const [id, concurrent] = await Promise.all([bind(first), bind(second)]);
    assert.ok(isBindingId(id));
    assert.equal(id, concurrent);
    const saved = await stat(file);
    assert.equal(saved.mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    const actual = JSON.parse(await readFile(file, "utf8"));
    assert.equal(actual.providers.openai.accounts[name].bindingId, id);
    delete actual.providers.openai.accounts[name].bindingId;
    assert.deepEqual(actual, data);
    assert.equal(await bind(second), id);
    assert.equal(await first.ensureBinding("openai", name, { ...expected, bindingId: id }), id);
    assert.equal((await stat(file)).ino, saved.ino);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("backfill fails without writing on stale data, cancellation, or publication failure", async () => {
  const backend = new InMemoryAccountStorageBackend();
  const store = new AccountStore(backend);
  await store.updateProvider("openai", () => ({ accounts: { work: oauth } }));
  const bind = (expected: StoredCredential, signal?: AbortSignal) =>
    store.ensureBinding("openai", "work", expected, signal);
  await assert.rejects(bind({ ...oauth, refresh: "replaced" }));
  await assert.rejects(bind({ ...oauth, extra: true }));
  await assert.rejects(bind(oauth, AbortSignal.abort()));
  const write = backend.withLockAsync.bind(backend);
  backend.withLockAsync = (mutate, signal) =>
    write(async (raw) => {
      const result = await mutate(raw);
      if (result.next !== undefined) throw new Error("publication failed");
      return result;
    }, signal);
  await assert.rejects(bind(oauth), /publication failed/);
  assert.equal(store.read().providers.openai.accounts.work.bindingId, undefined);
  backend.withLockAsync = write;
  assert.ok(isBindingId(await bind(oauth)));
});

test("invalid binding IDs are neither accepted nor automatically repaired", async () => {
  const backend = new InMemoryAccountStorageBackend();
  const store = new AccountStore(backend);
  const id = randomUUID();
  const wrongVersion = `${id.slice(0, 14)}5${id.slice(15)}`;
  const wrongVariant = `${id.slice(0, 19)}0${id.slice(20)}`;
  const uppercase = "ABCDEFAB-1234-4ABC-89AB-ABCDEFABCDEF";
  for (const bad of [null, 1, "", "invalid", `${id}\n`, wrongVersion, wrongVariant, uppercase]) {
    assert.equal(isBindingId(bad), false);
    const raw = JSON.stringify({
      version: 1,
      providers: { openai: { accounts: { work: { ...api, bindingId: bad } } } },
    });
    await store.writeRawForTest(raw);
    await assert.rejects(store.ensureBinding("openai", "work", api));
    assert.equal(
      backend.read((current) => current),
      raw,
    );
  }
});

test("Codex migration does not issue a binding until a verified snapshot needs it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-account-binding-migration-"));
  const legacy = join(dir, LEGACY_CODEX_ACCOUNTS_FILE);
  const file = join(dir, ACCOUNTS_FILE);
  try {
    const raw = JSON.stringify({ active: "work", accounts: { work: oauth } });
    await writeFile(legacy, raw);
    assert.equal((await migrateLegacyCodexAccountsFile(legacy, file)).status, "migrated");
    const store = new AccountStore(new FileAccountStorageBackend(file));
    const state = await store.readProviderAsync("openai-codex");
    assert.equal(state.active, "work");
    assert.equal(state.accounts.work.bindingId, undefined);
    const id = await store.ensureBinding("openai-codex", "work", state.accounts.work);
    assert.ok(isBindingId(id));
    assert.equal((await migrateLegacyCodexAccountsFile(legacy, file)).status, "canonical");
    assert.equal((await store.readProviderAsync("openai-codex")).accounts.work.bindingId, id);
    assert.equal(await readFile(legacy, "utf8"), raw);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
