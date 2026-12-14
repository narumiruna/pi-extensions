import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { syncErrorGuidance } from "../src/engine/sync/sync-error-guidance.js";
import { assertLegacyOwnerAllowsWrite, inspectLegacyOwner } from "../src/runtime/legacy-owner.js";

const hooks = vi.hoisted(() => ({
  route: (file: fs.PathLike) => file,
  stat: (_file: fs.PathLike) => {},
  open: (_file: fs.PathLike) => {},
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    lstatSync(file: fs.PathLike, options: fs.StatOptions) {
      const target = hooks.route(file);
      hooks.stat(target);
      return actual.lstatSync(target, options);
    },
    openSync(file: fs.PathLike, flags: number) {
      const target = hooks.route(file);
      hooks.open(target);
      return actual.openSync(target, flags);
    },
    readdirSync: (file: fs.PathLike) => actual.readdirSync(hooks.route(file)),
  };
});

const instance = "12345678-1234-1234-1234-123456789abc";
const token = "a".repeat(64);
const recordedPid = 1234;
const windows = process.platform === "win32";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const namespace = path.join(
  windows ? path.join(os.homedir(), "AppData", "Local") : "/tmp",
  `sync-daemon-${process.getuid?.() ?? hash(os.homedir()).slice(0, 12)}`,
);
let fixture: string;
let root: string;
let runtime: string;
let sandboxNamespace: string;

function errno(code: string) {
  return Object.assign(new Error(code), { code });
}

function simulateExitedPid() {
  return vi.spyOn(process, "kill").mockImplementation(() => {
    throw errno("ESRCH");
  });
}

function privateDir(directory: string) {
  fs.mkdirSync(directory, { mode: 0o700, recursive: true });
}

function put(file: string, text: string) {
  privateDir(path.dirname(file));
  fs.writeFileSync(file, text, { mode: 0o600 });
}

function identity(fields: Record<string, unknown> = {}) {
  const file = path.join(runtime, "identity.json");
  const bytes = JSON.stringify({ version: 1, root, instance, pid: recordedPid, token, ...fields });
  put(file, bytes);
  return { file, bytes };
}

function consent(stateName: ".pisync" | "pi-sync", afterExit: unknown) {
  const file = path.join(root, stateName, "daemon.json");
  const bytes = JSON.stringify({
    version: 1,
    root,
    handover: true,
    nonce: "b".repeat(64),
    setups: { sample: { fingerprint: "c".repeat(64), afterExit } },
  });
  put(file, bytes);
  return { file, bytes };
}

beforeEach(() => {
  fixture = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-legacy-owner-")));
  root = path.join(fixture, "agent");
  sandboxNamespace = path.join(fixture, "namespace");
  runtime = path.join(sandboxNamespace, hash(root));
  privateDir(root);
  hooks.route = (file) =>
    typeof file === "string" && (file === namespace || file.startsWith(`${namespace}${path.sep}`))
      ? sandboxNamespace + file.slice(namespace.length)
      : file;
});

afterEach(() => {
  vi.restoreAllMocks();
  hooks.route = (file) => file;
  hooks.stat = () => {};
  hooks.open = () => {};
  fs.rmSync(fixture, { recursive: true, force: true });
});

test("allows a root without legacy evidence without creating anything", () => {
  expect(inspectLegacyOwner(root)).toEqual({ allowed: true, state: "absent" });
  expect(() => assertLegacyOwnerAllowsWrite(root)).not.toThrow();
  expect(fs.readdirSync(fixture)).toEqual(["agent"]);
  expect(fs.readdirSync(root)).toEqual([]);
  expect(inspectLegacyOwner(path.join(fixture, "missing"))).toMatchObject({ allowed: false, state: "uncertain" });
});

test("uses the canonical root for live identity lookup and sends no signal", () => {
  const { file, bytes } = identity();
  privateDir(path.join(runtime, "owner.lock"));
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  const alias = path.join(fixture, "alias");
  fs.symlinkSync(root, alias, "junction");
  expect(inspectLegacyOwner(alias)).toMatchObject({ allowed: false, state: "live" });
  expect(kill).toHaveBeenCalledExactlyOnceWith(recordedPid, 0);
  expect(() => assertLegacyOwnerAllowsWrite(alias)).toThrow(/still running/);
  expect(fs.readFileSync(file, "utf8")).toBe(bytes);
});

test("allows a verified exited owner with no blocking evidence and keeps historical records", () => {
  const { file, bytes } = identity();
  const revokeRecord = consent("pi-sync", false);
  const archivedUpgrade = path.join(runtime, `upgrade-recovery-${instance}`, "upgrade-owner.json");
  put(archivedUpgrade, "archived");
  put(path.join(runtime, "clients.json"), "historical client ledger");
  const kill = simulateExitedPid();
  expect(inspectLegacyOwner(root)).toEqual({ allowed: true, state: "exited" });
  expect(kill).toHaveBeenCalledExactlyOnceWith(recordedPid, 0);
  expect(fs.readFileSync(file, "utf8")).toBe(bytes);
  expect(fs.readFileSync(revokeRecord.file, "utf8")).toBe(revokeRecord.bytes);
  expect(fs.readFileSync(archivedUpgrade, "utf8")).toBe("archived");
});

test.each(["EPERM", "EINVAL"])("fails closed for an inconclusive PID probe (%s)", (code) => {
  identity();
  const kill = vi.spyOn(process, "kill").mockImplementation(() => {
    throw errno(code);
  });
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  expect(kill).toHaveBeenCalledExactlyOnceWith(recordedPid, 0);
});

test.each([
  { version: 2 },
  { root: "/wrong-root" },
  { instance: "not-an-instance" },
  { token: "not-a-token" },
  { pid: 0 },
  { pid: -1 },
  { pid: 1.5 },
  { pid: 2_147_483_648 },
  { pid: "1234" },
])("rejects incompatible identity fields: %j", (fields) => {
  identity(fields);
  const kill = simulateExitedPid();
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  expect(kill).not.toHaveBeenCalled();
});

test.each([
  { issue: "invalid JSON", bytes: "{" },
  { issue: "size limit exceeded", bytes: " ".repeat(8193) },
])("rejects an unreadable identity: $issue", ({ bytes }) => {
  const file = path.join(runtime, "identity.json");
  put(file, bytes);
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  expect(fs.readFileSync(file, "utf8")).toBe(bytes);
});

test("does not treat an access failure as absent evidence", () => {
  const file = path.join(runtime, "identity.json");
  privateDir(runtime);
  hooks.stat = (target) => {
    if (target === file) throw errno("EACCES");
  };
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
});

test.skipIf(windows)("rejects nonprivate and aliased runtime and identity entries", () => {
  const { file, bytes } = identity();
  fs.chmodSync(sandboxNamespace, 0o755);
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  fs.chmodSync(sandboxNamespace, 0o700);
  fs.chmodSync(file, 0o644);
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  const outside = path.join(fixture, "outside.json");
  fs.renameSync(file, outside);
  fs.chmodSync(outside, 0o600);
  fs.symlinkSync(outside, file);
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  const moved = path.join(fixture, "runtime-original");
  fs.renameSync(runtime, moved);
  fs.symlinkSync(moved, runtime);
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  expect(fs.readFileSync(outside, "utf8")).toBe(bytes);
});

test.each(["startup.lock", "owner.lock"])("blocks %s with or without an exited PID record", (entry) => {
  const lock = path.join(runtime, entry);
  privateDir(lock);
  const stale = new Date("2000-01-01T00:00:00Z");
  fs.utimesSync(lock, stale, stale);
  expect(inspectLegacyOwner(root)).toMatchObject({
    allowed: false,
    state: "uncertain",
    reason: expect.stringContaining(entry === "owner.lock" ? "owner.lock remains without an owner identity" : entry),
  });
  identity();
  simulateExitedPid();
  assert.throws(
    () => assertLegacyOwnerAllowsWrite(root),
    (error: Error) => {
      expect(error.message).toContain(entry === "owner.lock" ? "PID has exited" : entry);
      expect(syncErrorGuidance(error)).toBe(error.message);
      return true;
    },
  );
  expect(fs.statSync(lock).mtimeMs).toBe(+stale);
});

test.each(["upgrade-owner.json", "session-write.json"])("retains and blocks pending legacy evidence: %s", (entry) => {
  const file = path.join(runtime, entry);
  const bytes = JSON.stringify({ version: 1, root, instance, pid: recordedPid, purpose: "cleanup" });
  put(file, bytes);
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  identity();
  simulateExitedPid();
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  expect(fs.readFileSync(file, "utf8")).toBe(bytes);
});

test.skipIf(windows)("blocks an unverified endpoint but not other roots' endpoints or retired archives", () => {
  const prefix = hash(root).slice(0, 16);
  privateDir(path.join(sandboxNamespace, `0000000000000000-${hash(instance).slice(0, 16)}`));
  privateDir(path.join(sandboxNamespace, `${prefix}-retained-abcXYZ`, "entry"));
  expect(inspectLegacyOwner(root)).toEqual({ allowed: true, state: "absent" });
  const endpoint = path.join(sandboxNamespace, `${prefix}-${hash(instance).slice(0, 16)}`);
  privateDir(endpoint);
  expect(() => assertLegacyOwnerAllowsWrite(root)).toThrow(/endpoint directory remains/);
  expect(fs.statSync(endpoint).isDirectory()).toBe(true);
});

test.each([".pisync", "pi-sync"] as const)("checks retained grants even without a runtime directory (%s)", (state) => {
  const { file, bytes } = consent(state, true);
  expect(() => assertLegacyOwnerAllowsWrite(root)).toThrow(/unattended grant remains/);
  expect(fs.readFileSync(file, "utf8")).toBe(bytes);
  consent(state, "false");
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  consent(state, false);
  expect(inspectLegacyOwner(root)).toEqual({ allowed: true, state: "absent" });
});

test("blocks split state roots and a legacy Continuous scheduler guard", () => {
  const legacy = path.join(root, ".pisync");
  privateDir(legacy);
  const scheduler = path.join(legacy, "continuous", "scheduler.lock");
  privateDir(scheduler);
  expect(() => assertLegacyOwnerAllowsWrite(root)).toThrow(/scheduler lock remains/);
  fs.rmdirSync(scheduler);
  privateDir(path.join(root, "pi-sync"));
  expect(() => assertLegacyOwnerAllowsWrite(root)).toThrow(/Both Pi Sync state directories/);
});

test("rejects an identity replaced between pathname validation and open", () => {
  const { file } = identity();
  const replacement = path.join(runtime, "replacement");
  put(replacement, fs.readFileSync(file, "utf8").replace(token, "d".repeat(64)));
  hooks.open = (target) => {
    if (target === file) fs.renameSync(replacement, file);
  };
  const kill = simulateExitedPid();
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  expect(kill).not.toHaveBeenCalled();
});

test.each(["appears", "appears and disappears"])("blocks when startup %s during inspection", (change) => {
  privateDir(runtime);
  const { file } = consent("pi-sync", false);
  const lock = path.join(runtime, "startup.lock");
  const timestamps = new Date("2000-01-01T00:00:00Z");
  fs.utimesSync(runtime, timestamps, timestamps);
  hooks.open = (target) => {
    if (target !== file) return;
    privateDir(lock);
    if (change === "appears and disappears") fs.rmdirSync(lock);
  };
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  expect(fs.existsSync(lock)).toBe(change === "appears");
});

test("blocks a runtime namespace that appears after the initial absence observation", () => {
  const state = path.join(root, ".pisync");
  hooks.stat = (file) => {
    if (file === state) privateDir(path.join(runtime, "owner.lock"));
  };
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
});

test("blocks a consent replacement after a no-grant document was read", () => {
  const { file, bytes } = consent("pi-sync", false);
  const replacement = `${file}.tmp`;
  const granted = bytes.replace('"afterExit":false', '"afterExit":true');
  put(replacement, granted);
  const continuous = path.join(root, "pi-sync", "continuous");
  hooks.stat = (target) => {
    if (target === continuous) {
      hooks.stat = () => {};
      fs.renameSync(replacement, file);
    }
  };
  expect(inspectLegacyOwner(root)).toMatchObject({ allowed: false, state: "uncertain" });
  expect(fs.readFileSync(file, "utf8")).toBe(granted);
});
