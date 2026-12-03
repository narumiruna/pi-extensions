import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { findPackageJSON } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [target, hostRoot] = process.argv.slice(2);
assert.ok(target, "Usage: node installed-artifact-smoke.mjs <package-directory> [host-npm-root]");
assert.ok(!process.env.NODE_PATH, "Unset NODE_PATH to test package-local dependencies");
const sync = await realpath(resolve(target));
const manifest = JSON.parse(await readFile(join(sync, "package.json"), "utf8"));
assert.deepEqual(manifest.pi.extensions, ["./dist/index.ts"]);
assert.deepEqual((await readdir(join(sync, "dist"))).sort(), ["chunks", "index.ts", "index.ts.map"]);
const host = hostRoot ? pathToFileURL(join(resolve(hostRoot), "package.json")) : import.meta.url;
const hostManifest = findPackageJSON("@earendil-works/pi-coding-agent", host);
assert.ok(hostManifest, "Pi must be installed in the host npm root");
const root = await realpath(await mkdtemp(join(tmpdir(), "pi-sync-installed-")));
const agentDir = join(root, "agent");
process.env.PI_CODING_AGENT_DIR = agentDir;
const requests = [];
const server = createServer((request, response) => {
  requests.push(`${request.method} ${request.url}`);
  response.writeHead(404).end();
});
let loaded;
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await mkdir(agentDir);
  await writeFile(join(agentDir, "settings.json"), "{}\n");
  await writeFile(
    join(agentDir, "pi-sync.json"),
    JSON.stringify({
      version: 3,
      activeSyncSetup: "home",
      onSwitch: "ask-before-pull",
      storageConnections: {
        dav: {
          type: "webdav",
          url: `http://127.0.0.1:${address.port}/dav`,
          credentials: { username: "fixture", password: "fixture" },
        },
      },
      syncSetups: {
        home: {
          storage: { connection: "dav", path: "pi-sync/home" },
          sync: { include: ["settings.json"], automatic: false },
        },
      },
    }),
    { mode: 0o600 },
  );
  const { DefaultResourceLoader, SessionManager, SettingsManager } = await import(
    pathToFileURL(join(dirname(hostManifest), "dist/index.js")).href
  );
  const loader = new DefaultResourceLoader({
    cwd: root,
    agentDir,
    settingsManager: SettingsManager.inMemory({}),
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    additionalExtensionPaths: [sync],
  });
  await loader.reload();
  loaded = loader.getExtensions();
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  const [extension] = loaded.extensions;
  assert.equal(extension.resolvedPath, join(sync, manifest.pi.extensions[0]));
  assert.deepEqual([...extension.commands.keys()], ["sync"]);
  let activeTools = [];
  loaded.runtime.getActiveTools = () => [...activeTools];
  loaded.runtime.setActiveTools = (names) => {
    activeTools = [...names];
  };
  const notices = [];
  const statuses = new Map([["unrelated", "keep"]]);
  const ctx = {
    cwd: root,
    hasUI: true,
    mode: "rpc",
    sessionManager: SessionManager.inMemory(root),
    isIdle: () => true,
    hasPendingMessages: () => false,
    isProjectTrusted: () => false,
    ui: {
      notify: (message, level) => notices.push({ message, level }),
      setStatus(key, value) {
        if (value === undefined) statuses.delete(key);
        else statuses.set(key, value);
      },
      setWidget() {},
    },
  };
  const emit = async (type, reason) => {
    for (const handler of extension.handlers.get(type) ?? []) await handler({ type, reason }, ctx);
  };
  try {
    assert.ok(extension.handlers.has("session_start"));
    assert.ok(extension.handlers.has("session_shutdown"));
    await emit("session_start", "startup");
    const command = extension.commands.get("sync");
    await command.handler("help", ctx);
    assert.ok(
      notices.some(({ message }) => message.includes("Usage: /sync")),
      JSON.stringify(notices),
    );
    assert.deepEqual(requests, []);
    await command.handler("diff", ctx);
    assert.deepEqual(requests, ["GET /dav/pi-sync/home/latest.json"]);
    assert.ok(
      notices.some(({ message }) => message.includes("Remote is empty")),
      JSON.stringify(notices),
    );
    assert.ok(
      notices.every(({ level }) => level !== "error"),
      JSON.stringify(notices),
    );
    assert.equal(await readFile(join(agentDir, "settings.json"), "utf8"), "{}\n");
  } finally {
    await emit("session_shutdown", "quit");
  }
  assert.deepEqual(statuses, new Map([["unrelated", "keep"]]));
  const { version } = JSON.parse(await readFile(hostManifest, "utf8"));
  console.log(`PASS Pi ${version}: installed Sync Jiti entry, lazy /sync help and WebDAV diff, and session cleanup`);
} finally {
  loaded?.runtime.invalidate("installed Sync smoke complete");
  if (server.listening) {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
  await rm(root, { recursive: true, force: true });
}
