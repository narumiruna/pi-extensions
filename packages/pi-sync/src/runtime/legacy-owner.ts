import { createHash } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
} from "node:fs";
import { homedir, uptime } from "node:os";
import path from "node:path";
import { record } from "../engine/record.js";

export type LegacyOwnerStatus =
  | { allowed: true; state: "absent" | "exited" }
  | { allowed: false; state: "live" | "uncertain"; reason: string };

const HASH = /^[a-f0-9]{64}$/u;
const RECORD_LIMIT = 8192;
const LEGACY_LEASE_MS = 30_000;
const CONSENT_LIMIT = 65_536 + 65_536 / 64;

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function stat(file: string) {
  return lstatSync(file, { bigint: true, throwIfNoEntry: false });
}

function sameEntry(before: BigIntStats | undefined, after: BigIntStats | undefined, contents: boolean) {
  if (!before || !after) return before === after;
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.mode === after.mode &&
    before.uid === after.uid &&
    (!contents ||
      (before.size === after.size &&
        before.nlink === after.nlink &&
        before.birthtimeNs === after.birthtimeNs &&
        before.ctimeNs === after.ctimeNs &&
        before.mtimeNs === after.mtimeNs))
  );
}

function invalid(): never {
  throw new Error("Invalid or changed legacy evidence.");
}

function observeEvidence(uid: number | undefined, windows: boolean) {
  const entries: { file: string; before: BigIntStats | undefined; contents: boolean }[] = [];
  function observe(file: string, contents = true) {
    const before = stat(file);
    entries.push({ file, before, contents });
    return before;
  }
  function privateToUser(info: BigIntStats) {
    return (uid === undefined || info.uid === BigInt(uid)) && (windows || (info.mode & 0o077n) === 0n);
  }
  return {
    observe,
    directory(file: string, privateEntry: boolean, contents = true) {
      const before = observe(file, contents);
      if (before && (!before.isDirectory() || (privateEntry && !privateToUser(before)))) invalid();
      return before;
    },
    record(file: string, limit: number) {
      const before = observe(file);
      if (!before) return undefined;
      if (!before.isFile() || !privateToUser(before) || before.size > BigInt(limit)) invalid();
      const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        if (!sameEntry(before, fstatSync(fd, { bigint: true }), true)) invalid();
        const bytes = Buffer.alloc(Number(before.size) + 1);
        const length = readSync(fd, bytes, 0, bytes.length, 0);
        if (BigInt(length) !== before.size || !sameEntry(before, fstatSync(fd, { bigint: true }), true)) invalid();
        return { value: JSON.parse(bytes.toString("utf8", 0, length)) as unknown, info: before };
      } finally {
        closeSync(fd);
      }
    },
    verify() {
      for (const { file, before, contents } of entries) {
        if (!sameEntry(before, stat(file), contents)) invalid();
      }
    },
  };
}

function isHash(value: unknown): value is string {
  return typeof value === "string" && HASH.test(value);
}

function ownerPid(value: unknown, root: string): number | undefined {
  if (value === undefined) return undefined;
  if (
    !record(value) ||
    value.version !== 1 ||
    value.root !== root ||
    typeof value.instance !== "string" ||
    !/^[a-f0-9-]{36}$/u.test(value.instance) ||
    !isHash(value.token) ||
    typeof value.pid !== "number" ||
    !Number.isSafeInteger(value.pid) ||
    value.pid <= 0 ||
    value.pid > 2_147_483_647
  )
    return invalid();
  return value.pid;
}

function hasRetainedGrant(value: unknown, root: string) {
  if (value === undefined) return false;
  if (
    !record(value) ||
    value.version !== 1 ||
    value.root !== root ||
    value.handover !== true ||
    !isHash(value.nonce) ||
    !record(value.setups)
  )
    return invalid();
  let grants = 0;
  for (const setup of Object.values(value.setups)) {
    if (
      !record(setup) ||
      !isHash(setup.fingerprint) ||
      (setup.automaticFingerprint !== undefined && !isHash(setup.automaticFingerprint)) ||
      typeof setup.afterExit !== "boolean" ||
      (setup.cwd !== undefined &&
        (typeof setup.cwd !== "string" || !path.isAbsolute(setup.cwd) || setup.cwd.includes("\0"))) ||
      (setup.sessionDir !== undefined &&
        (typeof setup.sessionDir !== "string" || !path.isAbsolute(setup.sessionDir))) ||
      (setup.model !== undefined &&
        (!record(setup.model) ||
          typeof setup.model.provider !== "string" ||
          typeof setup.model.id !== "string" ||
          !isHash(setup.model.signature) ||
          !["stored", "environment", "models_json_key", "models_json_command"].includes(
            String(setup.model.authSource),
          )))
    )
      return invalid();
    if (setup.afterExit) grants += 1;
  }
  if (Buffer.byteLength(JSON.stringify(value)) + grants > CONSENT_LIMIT) invalid();
  return grants > 0;
}

function isExited(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
    throw error;
  }
}

function priorWindowsBootLock(file: string, lock: BigIntStats, identity: BigIntStats) {
  if (!lock.isDirectory() || file.startsWith("\\\\") || identity.nlink !== 1n) return false;
  if (!lock.ino || !identity.ino || lock.dev !== identity.dev) return false;
  const seconds = uptime();
  if (!Number.isFinite(seconds) || seconds <= 0) return false;
  const cutoff = BigInt(Date.now() - Math.ceil(seconds * 1000) - LEGACY_LEASE_MS) * 1_000_000n;
  const renewedAfter = identity.ctimeNs + BigInt(LEGACY_LEASE_MS) * 1_000_000n;
  return (
    lock.birthtimeNs > 0n &&
    lock.birthtimeNs < identity.birthtimeNs &&
    identity.birthtimeNs <= identity.mtimeNs &&
    identity.mtimeNs <= identity.ctimeNs &&
    renewedAfter < lock.mtimeNs &&
    renewedAfter < lock.ctimeNs &&
    lock.mtimeNs < cutoff &&
    lock.ctimeNs < cutoff &&
    readdirSync(file).length === 0
  );
}

function uncertain(detail: string): LegacyOwnerStatus {
  return {
    allowed: false,
    state: "uncertain",
    reason: `${detail} Close older Pi sessions and resolve legacy ownership with the previous Pi Sync release. Keep the recovery files.`,
  };
}

export function inspectLegacyOwner(agentRoot: string): LegacyOwnerStatus {
  try {
    const root = realpathSync(path.resolve(agentRoot));
    const uid = process.getuid?.();
    const windows = process.platform === "win32";
    const evidence = observeEvidence(uid, windows);
    if (!evidence.directory(root, false, false)) return invalid();
    const hash = digest(root);
    const base = windows ? path.join(homedir(), "AppData", "Local") : "/tmp";
    const namespace = path.join(base, `sync-daemon-${uid ?? digest(homedir()).slice(0, 12)}`);
    const runtime = path.join(namespace, hash);
    const hasNamespace = evidence.directory(namespace, true, false);
    let pid: number | undefined;
    if (hasNamespace && evidence.directory(runtime, true)) {
      const identity = evidence.record(path.join(runtime, "identity.json"), RECORD_LIMIT);
      pid = ownerPid(identity?.value, root);
      if (pid !== undefined && !isExited(pid))
        return {
          allowed: false,
          state: "live",
          reason: "The legacy Pi Sync daemon is still running. Close older Pi sessions and wait for it to exit.",
        };
      if (evidence.observe(path.join(runtime, "startup.lock")))
        return uncertain("A legacy Pi Sync startup.lock remains.");
      const ownerFile = path.join(runtime, "owner.lock");
      const lock = evidence.observe(ownerFile);
      if (lock) {
        if (!identity || pid === undefined)
          return uncertain("A legacy Pi Sync owner.lock remains without an owner identity.");
        if (!windows || !priorWindowsBootLock(ownerFile, lock, identity.info))
          return uncertain(
            "The recorded daemon PID has exited, but the legacy Pi Sync owner.lock remains. Its current owner is unknown.",
          );
      }
      if (evidence.observe(path.join(runtime, "upgrade-owner.json")))
        return uncertain("A legacy Pi Sync upgrade or recovery is pending.");
      if (evidence.observe(path.join(runtime, "session-write.json")))
        return uncertain("A legacy Pi Sync session write marker remains.");
    }
    const canonical = path.join(root, "pi-sync");
    const legacy = path.join(root, ".pisync");
    const hasCanonical = evidence.directory(canonical, false);
    const hasLegacy = evidence.directory(legacy, false);
    if (hasCanonical && hasLegacy) return uncertain("Both Pi Sync state directories exist.");
    if (hasCanonical || hasLegacy) {
      const state = hasLegacy ? legacy : canonical;
      if (hasRetainedGrant(evidence.record(path.join(state, "daemon.json"), CONSENT_LIMIT)?.value, root))
        return uncertain("A legacy Pi Sync unattended grant remains.");
      const continuous = path.join(state, "continuous");
      if (evidence.directory(continuous, true) && evidence.observe(path.join(continuous, "scheduler.lock")))
        return uncertain("A legacy Pi Sync Continuous scheduler lock remains.");
    }
    if (!windows && hasNamespace) {
      const endpoint = new RegExp(`^${hash.slice(0, 16)}-[a-f0-9]{16}$`, "u");
      if (readdirSync(namespace).some((name) => endpoint.test(name)))
        return uncertain("A legacy Pi Sync endpoint directory remains.");
    }
    if (realpathSync(path.resolve(agentRoot)) !== root) return invalid();
    evidence.verify();
    return { allowed: true, state: pid === undefined ? "absent" : "exited" };
  } catch {
    return uncertain("Cannot verify legacy Pi Sync ownership.");
  }
}

export function assertLegacyOwnerAllowsWrite(agentRoot: string): void {
  const status = inspectLegacyOwner(agentRoot);
  if (!status.allowed) throw Object.assign(new Error(status.reason), { code: "PI_SYNC_LEGACY_OWNER" });
}
