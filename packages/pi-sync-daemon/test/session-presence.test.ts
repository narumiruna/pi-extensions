import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, vi } from "vitest";
import { runtimePaths } from "../src/identity.js";
import { createSessionPresence, sessionPresenceReader } from "../src/session-presence.js";

async function fixture(context: { onTestFinished(cleanup: () => Promise<void>): void }) {
  const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "pi-presence-"));
  const root = path.join(directory, "agent");
  const sessions = path.join(directory, "external-sessions");
  await fs.mkdir(root);
  await fs.mkdir(sessions);
  const paths = await runtimePaths(root);
  context.onTestFinished(async () => {
    await fs.rm(paths.directory, { recursive: true, force: true });
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { root, directory, sessions, paths, reader: sessionPresenceReader(root) };
}

const validate = () => {};

test("private presence survives writer recreation without any daemon or settings file", async (context) => {
  const { root, sessions, paths } = await fixture(context);
  const first = await createSessionPresence(root);
  const second = await createSessionPresence(root);
  const a = path.join(sessions, "a.jsonl");
  const b = path.join(sessions, "b.jsonl");
  await first.publish([a], undefined);
  await second.publish([b], undefined);
  assert.deepEqual((await sessionPresenceReader(root).files()).sort(), [a, b]);
  await assert.rejects(fs.stat(paths.identity), { code: "ENOENT" });
  await assert.rejects(fs.stat(path.join(root, "pi-sync.json")), { code: "ENOENT" });
  await first.publish([path.join(sessions, "c.jsonl")], undefined);
  assert.deepEqual((await sessionPresenceReader(root).files()).sort(), [b, path.join(sessions, "c.jsonl")]);
});

test("an alias of the same agent root publishes the same protection", async (context) => {
  const { root, directory, sessions, reader } = await fixture(context);
  const alias = path.join(directory, "alias");
  await fs.symlink(root, alias, "junction");
  const current = path.join(sessions, "current.jsonl");
  await (await createSessionPresence(alias)).publish([current], undefined);
  await assert.rejects(
    reader.protect([current], async () => assert.fail("tried to replace a live session"), validate),
    /protects this path/u,
  );
  await assert.rejects(
    reader.protect([sessions], async () => assert.fail("tried to remove a live ancestor"), validate),
    /protects this path/u,
  );
  assert.equal(await reader.protect([path.join(sessions, "other.jsonl")], async () => "allowed", validate), "allowed");
});

test("Pi cannot complete publication while an earlier writer is still working", async (context) => {
  const { root, sessions, paths, reader } = await fixture(context);
  const current = path.join(sessions, "current.jsonl");
  const entered = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const registration = await createSessionPresence(root);
  const write = reader.protect(
    [current],
    async () => {
      entered.resolve();
      await finished.promise;
    },
    validate,
  );
  const abort = new AbortController();
  const afterDeadline = Promise.withResolvers<void>();
  const marker = path.join(paths.directory, "session-write.json");
  const stat = fs.lstat.bind(fs);
  let probes = 0;
  let observeReaders = false;
  let time = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => time);
  const observe = vi.spyOn(fs, "lstat").mockImplementation(async (path, ...args) => {
    if (observeReaders && path === marker) {
      if (++probes === 1) time += 6_000;
      else afterDeadline.resolve();
    }
    return stat(path, ...args);
  });
  let ready = false;
  let published: Promise<void> | undefined;
  try {
    await entered.promise;
    observeReaders = true;
    published = registration.publish([current], undefined, abort.signal).then(() => {
      ready = true;
    });
    void published.catch(() => {});
    await Promise.race([
      afterDeadline.promise,
      published.then(() => assert.fail("Pi became ready while the earlier writer was still live")),
    ]);
    assert.deepEqual(await reader.files(), [current]);
    await fs.stat(marker);
    assert.equal(ready, false);
    finished.resolve();
    await write;
    await published;
    assert.equal(ready, true);
    await assert.rejects(
      reader.protect([current], async () => assert.fail("stale write"), validate),
      /protects this path/u,
    );
  } finally {
    abort.abort();
    finished.resolve();
    await Promise.allSettled([write, published]);
    observe.mockRestore();
    clock.mockRestore();
  }
});

test("cancellation stops the registration wait without releasing the earlier writer", async (context) => {
  const { root, sessions, paths, reader } = await fixture(context);
  const current = path.join(sessions, "current.jsonl");
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const registration = await createSessionPresence(root);
  const write = reader.protect(
    [current],
    async () => {
      reached.resolve();
      await release.promise;
    },
    validate,
  );
  const abort = new AbortController();
  let waiting: Promise<void> | undefined;
  try {
    await reached.promise;
    waiting = registration.publish([current], undefined, abort.signal);
    void waiting.catch(() => {});
    await vi.waitFor(async () => assert.deepEqual(await reader.files(), [current]));
    abort.abort();
    await assert.rejects(waiting, { name: "AbortError" });
    await fs.stat(path.join(paths.directory, "session-write.json"));
    assert.deepEqual(await reader.files(), [current]);
  } finally {
    abort.abort();
    release.resolve();
    await Promise.allSettled([write, waiting]);
  }
});

test("a pending transition protects its directory but not another root", async (context) => {
  const { root, sessions, reader } = await fixture(context);
  const registration = await createSessionPresence(root);
  const current = path.join(sessions, "open.jsonl");
  const other = path.join(sessions, "other.jsonl");
  await registration.publish([current], sessions);
  await assert.rejects(
    reader.protect([other], async () => assert.fail("unknown next session"), validate),
    /protects this path/u,
  );
  assert.equal(await reader.protect([path.join(root, "AGENTS.md")], async () => 42, validate), 42);
  await registration.publish([current], undefined);
  assert.equal(await reader.protect([other], async () => 42, validate), 42);
});

test("an unreadable presence record preserves evidence and refuses local mutation", async (context) => {
  const { root, sessions, paths, reader } = await fixture(context);
  await createSessionPresence(root);
  const record = path.join(paths.directory, `presence-${"0".repeat(36)}.json`);
  await fs.writeFile(record, "{", { mode: 0o600 });
  await assert.rejects(
    reader.protect([path.join(sessions, "other.jsonl")], async () => assert.fail("unsafe write"), validate),
  );
  assert.equal(await fs.readFile(record, "utf8"), "{");
  await assert.rejects(fs.stat(path.join(paths.directory, "session-write.json")), { code: "ENOENT" });
});

test("only a proven dead owner can lose its stale record", async (context) => {
  const { root, sessions, paths, reader } = await fixture(context);
  await createSessionPresence(root);
  const child = spawn(process.execPath, ["--eval", ""], { stdio: "ignore" });
  const pid = child.pid;
  const [exitCode] = await once(child, "close");
  assert.equal(exitCode, 0);
  assert.ok(pid);
  const id = "0".repeat(36);
  const record = path.join(paths.directory, `presence-${id}.json`);
  await fs.writeFile(
    record,
    JSON.stringify({ version: 1, root, id, pid, files: [path.join(sessions, "other.jsonl")] }),
    { mode: 0o600 },
  );
  assert.deepEqual(await reader.files(), []);
  await assert.rejects(fs.stat(record), { code: "ENOENT" });
});

test.skipIf(process.platform === "win32")("a symlink is not a private presence file", async (context) => {
  const { root, sessions, paths, reader } = await fixture(context);
  await createSessionPresence(root);
  const destination = path.join(root, "untouched");
  await fs.writeFile(destination, "external", { mode: 0o600 });
  const record = path.join(paths.directory, `presence-${"0".repeat(36)}.json`);
  await fs.symlink(destination, record);
  await assert.rejects(reader.protect([sessions], async () => assert.fail("unsafe write"), validate));
  assert.equal((await fs.lstat(record)).isSymbolicLink(), true);
  assert.equal(await fs.readFile(destination, "utf8"), "external");
});
