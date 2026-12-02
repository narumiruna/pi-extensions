import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs/promises";
import { configureEngineHost } from "@narumitw/pi-sync-daemon/engine/host";
import { legacyStateDir, migrateLegacyStateDirectory } from "@narumitw/pi-sync-daemon/engine/state/state-directory";

const root = process.argv[2];
assert.ok(root && process.send && process.disconnect);
configureEngineHost({ root: () => root, mutate: (_file, action) => action(), review: async () => false });

const rename = fs.rename;
fs.rename = async (from, to) => {
  if (from === legacyStateDir(root)) {
    const resume = once(process, "message");
    process.send("guard-held");
    const [message] = await resume;
    assert.equal(message, "publish");
  }
  await rename(from, to);
};

try {
  assert.equal((await migrateLegacyStateDirectory()).status, "migrated");
} finally {
  fs.rename = rename;
  process.disconnect();
}
