import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { test, vi } from "vitest";
import { createFleetDebugLog, FLEET_LOG_FILENAME } from "../src/diagnostics/debug-log.js";
import { fleetDebugFixture } from "./debug-fixture.js";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, writeSync: vi.fn(fs.writeSync) };
});

const posix = process.getuid !== undefined;

test.skipIf(!posix)("independent writers append bounded private JSON records", (context) => {
  const { root, logPath, records } = fleetDebugFixture(context);
  const warn = vi.fn();
  const write = createFleetDebugLog(root, warn);
  write("startup", {}, 5);
  createFleetDebugLog(root, warn)("peer_list", { peerCount: 10_000, issueCount: 3, saturated: true }, 2.7);
  write("shutdown", {}, 1);
  assert.equal(warn.mock.calls.length, 0);
  assert.equal(statSync(logPath).mode & 0o777, 0o600);
  assert.ok(
    readFileSync(logPath, "utf8")
      .trimEnd()
      .split("\n")
      .every((line) => Buffer.byteLength(line) + 2 <= 1024),
  );
  assert.deepEqual(
    records().map(({ time, ...record }) => {
      assert.equal(new Date(String(time)).toISOString(), time);
      return record;
    }),
    [
      { version: 1, pid: process.pid, event: "startup", outcome: "completed", durationMs: 5 },
      {
        version: 1,
        pid: process.pid,
        event: "peer_list",
        outcome: "completed",
        durationMs: 3,
        peerCount: 512,
        issueCount: 3,
        saturated: true,
      },
      { version: 1, pid: process.pid, event: "shutdown", outcome: "completed", durationMs: 1 },
    ],
  );
});

test.skipIf(!posix)("a short append cannot corrupt a later writer's record", async (context) => {
  const { root, logPath } = fleetDebugFixture(context);
  const { writeSync: actualWrite } = await vi.importActual<typeof import("node:fs")>("node:fs");
  const warn = vi.fn();
  const first = createFleetDebugLog(root, warn);
  first("startup", {}, 1);
  vi.mocked(writeSync).mockImplementationOnce((fd, bytes) => {
    assert.ok(Buffer.isBuffer(bytes));
    return actualWrite(fd, bytes.subarray(0, Math.floor(bytes.length / 2)));
  });
  first("spawn", { outcome: "partial" }, 2);
  const partial = readFileSync(logPath, "utf8");
  first("shutdown", {}, 3);
  assert.equal(warn.mock.calls.length, 1);
  assert.equal(readFileSync(logPath, "utf8"), partial);

  const nextWarn = vi.fn();
  createFleetDebugLog(root, nextWarn)("peer_list", { peerCount: 1 }, 4);
  assert.equal(nextWarn.mock.calls.length, 0);
  const contents = readFileSync(logPath, "utf8");
  assert.ok(contents.startsWith(partial));
  const events = contents
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line).event;
      } catch {
        return "incomplete";
      }
    });
  assert.deepEqual(events, ["startup", "incomplete", "peer_list"]);
});

test.skipIf(!posix)("a parent directory alias does not block logging to a private profile", (context) => {
  const { root } = fleetDebugFixture(context);
  const profiles = join(root, "profiles");
  const agent = join(profiles, "agent");
  const alias = join(root, "alias");
  mkdirSync(agent, { recursive: true, mode: 0o700 });
  symlinkSync(profiles, alias);
  const warn = vi.fn();
  createFleetDebugLog(join(alias, "agent"), warn)("startup", {}, 1);
  assert.equal(warn.mock.calls.length, 0);
  const logPath = join(agent, FLEET_LOG_FILENAME);
  assert.equal(statSync(logPath).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(logPath, "utf8").trim()).event, "startup");
});

test
  .skipIf(!posix)
  .for(["symlink", "hard link", "directory", "public file", "writable root", "symlink root", "missing root"])(
  "the logger rejects a %s without modifying it and warns once",
  (kind, context) => {
    const { root, logPath } = fleetDebugFixture(context);
    const original = join(root, "canary");
    writeFileSync(original, "do not modify", { mode: 0o600 });
    let targetRoot = root;
    if (kind === "symlink") symlinkSync(original, logPath);
    if (kind === "hard link") linkSync(original, logPath);
    if (kind === "directory") mkdirSync(logPath);
    if (kind === "public file") {
      writeFileSync(logPath, "do not modify");
      chmodSync(logPath, 0o644);
    }
    if (kind === "writable root") chmodSync(root, 0o770);
    if (kind === "symlink root") {
      targetRoot = join(root, "alias");
      symlinkSync(root, targetRoot);
    }
    if (kind === "missing root") targetRoot = join(root, "missing");
    const warn = vi.fn();
    const write = createFleetDebugLog(targetRoot, warn);
    write("startup", {}, 1);
    write("shutdown", {}, 1);
    assert.equal(warn.mock.calls.length, 1);
    assert.equal(readFileSync(original, "utf8"), "do not modify");
    if (kind === "public file") {
      assert.equal(readFileSync(logPath, "utf8"), "do not modify");
      assert.equal(statSync(logPath).mode & 0o777, 0o644);
    } else if (kind === "directory") assert.ok(lstatSync(logPath).isDirectory());
    else if (kind === "symlink") assert.ok(lstatSync(logPath).isSymbolicLink());
    else if (kind === "hard link") assert.equal(lstatSync(logPath).nlink, 2);
    else assert.equal(existsSync(logPath), false);
  },
);
