import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { ACCOUNTS_FILE, AccountStore, migrateLegacyCodexAccountsFile } from "../src/accounts.js";
import { FileAccountStorageBackend } from "../src/storage.js";

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  fchmodSync() {
    throw Object.assign(new Error("fchmod denied"), { code: "EPERM" });
  },
}));

test("when chmod is denied, storage and migration only accept already private files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-accounts-private-"));
  const file = join(dir, ACCOUNTS_FILE);
  const legacy = join(dir, "pi-codex-accounts.json");
  try {
    const store = new AccountStore(new FileAccountStorageBackend(file));
    await writeFile(file, JSON.stringify({ version: 1, providers: {} }), { mode: 0o600 });
    assert.equal((await store.readAsync()).version, 1);
    assert.equal((await migrateLegacyCodexAccountsFile(legacy, file)).status, "canonical");

    await chmod(file, 0o644);
    await assert.rejects(store.readAsync(), { code: "EPERM" });
    await assert.rejects(migrateLegacyCodexAccountsFile(legacy, file), { code: "EPERM" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
