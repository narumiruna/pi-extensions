import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
} from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import lockfile from "proper-lockfile";
import type { CommandOptions } from "../commands/command-types.js";
import { type EngineContext as ExtensionCommandContext, engineHost, getEngineRoot } from "../host.js";
import { canonicalRootGuard, processExists, withCleanup } from "../operation-guards.js";
import { throwIfAborted } from "../sync/signals.js";
import {
  canReclaim,
  describeLock,
  LOCK_GUARD_STALE_MS,
  LOCK_GUARD_UPDATE_MS,
  supportsRecovery,
} from "./lock-policy.js";
import { LOCKFILE_FS_ADAPTER } from "./lockfile-fs.js";
import { stateDir } from "./state-directory.js";
import type { LockFile } from "./state-types.js";
import { ensureStateDir, lockPath } from "./sync-state-store.js";

const MAX_PROCESS_ID = 2_147_483_647;

interface Guard {
  release: () => Promise<void>;
  throwIfCompromised: () => void;
  isCompromised: () => boolean;
}

export type LockInspection = { status: "missing" } | { status: "unreadable" } | { status: "valid"; lock: LockFile };

type Review = <T>(ask: () => Promise<T>) => Promise<T>;
interface Lease {
  path: string;
  contents: Buffer;
  active(): boolean;
  release(): Promise<void>;
}
const activeLock = new AsyncLocalStorage<{ current?: Lease; review?: Review }>();

export function reviewOutsideLock<T>(ask: () => Promise<T>): Promise<T> {
  const review = activeLock.getStore()?.review;
  return review ? review(ask) : ask();
}

export function assertTransferLock() {
  const scope = activeLock.getStore();
  if (scope?.current && !scope.current.active()) throw new Error("Pi Sync lost its operation lock.");
}

export function captureStartupReviewLock(): (() => boolean) | undefined {
  const owner = activeLock.getStore()?.current;
  if (!owner?.active()) return;
  const guardPath = `${owner.path}.guard`;
  const originalGuard = lstatSync(guardPath, { bigint: true, throwIfNoEntry: false });
  const originalLock = lstatSync(owner.path, { bigint: true, throwIfNoEntry: false });
  if (!originalGuard?.isDirectory() || !originalLock?.isFile()) return;
  const validate = () => {
    if (!owner.active() || owner.path !== lockPath()) return false;
    const guard = lstatSync(guardPath, { bigint: true, throwIfNoEntry: false });
    const candidate = lstatSync(owner.path, { bigint: true, throwIfNoEntry: false });
    if (
      !guard?.isDirectory() ||
      guard.dev !== originalGuard.dev ||
      guard.ino !== originalGuard.ino ||
      Number(guard.mtimeMs) < Date.now() - LOCK_GUARD_STALE_MS ||
      !candidate?.isFile() ||
      candidate.dev !== originalLock.dev ||
      candidate.ino !== originalLock.ino ||
      candidate.size !== BigInt(owner.contents.length)
    )
      return false;
    const fd = openSync(owner.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const opened = fstatSync(fd, { bigint: true });
      if (!opened.isFile() || opened.dev !== candidate.dev || opened.ino !== candidate.ino) return false;
      const current = Buffer.alloc(owner.contents.length + 1);
      let offset = 0;
      while (offset < current.length) {
        const count = readSync(fd, current, offset, current.length - offset, offset);
        if (!count) break;
        offset += count;
      }
      return current.subarray(0, offset).equals(owner.contents);
    } finally {
      closeSync(fd);
    }
  };
  return validate() ? validate : undefined;
}

function lockLocation() {
  const configuredRoot = getEngineRoot();
  const root = realpathSync(configuredRoot);
  const assertRoot = canonicalRootGuard(root);
  const directory = stateDir(root);
  const file = path.join(directory, "lock");
  const original = lstatSync(directory);
  const assertLocation = () => {
    assertRoot();
    if (getEngineRoot() !== configuredRoot || realpathSync(configuredRoot) !== root || stateDir(root) !== directory)
      throw new Error("Pi Sync operation lock directory changed.");
    const current = lstatSync(directory);
    if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino)
      throw new Error("Pi Sync operation lock directory changed.");
  };
  assertLocation();
  return { file, assertLocation };
}

function lockStamp(file: string) {
  const info = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1n) throw new Error("Unsafe Pi Sync operation lock file.");
  return `${info.dev}:${info.ino}:${info.ctimeNs}:${info.mtimeNs}:${info.size}`;
}

export async function withLock<T>(
  command: string,
  fn: () => Promise<T>,
  options: { reclaimStale?: boolean; review?: <R>(ask: () => Promise<R>, unlocked: Review) => Promise<R> } = {},
): Promise<T> {
  await ensureStateDir();
  const location = lockLocation();
  const acquire = () => acquireLease(command, location, options.reclaimStale);
  const scope: { current?: Lease; review?: Review } = { current: await acquire() };
  const release = async () => {
    const lease = scope.current;
    scope.current = undefined;
    await lease?.release();
  };
  const review = options.review;
  if (review) {
    scope.review = (ask) =>
      review(ask, async (confirm) => {
        if (!scope.current?.active()) throw new Error("Pi Sync lost its operation lock.");
        await release();
        const answer = await confirm();
        if (!answer) return answer;
        location.assertLocation();
        scope.current = await acquire();
        return answer;
      });
  }
  return withCleanup(() => activeLock.run(scope, fn), release);
}

async function acquireLease(
  command: string,
  location: ReturnType<typeof lockLocation>,
  reclaimStale?: boolean,
): Promise<Lease> {
  const { file, assertLocation } = location;
  const lock: LockFile = {
    ...(supportsRecovery(command) ? { version: 2 } : {}),
    id: randomUUID(),
    pid: process.pid,
    command,
    startedAt: new Date().toISOString(),
  };
  let guard: Guard | undefined;
  let written: string | undefined;
  const release = async () => {
    const held = guard;
    if (!held) return;
    await withCleanup(
      async () => {
        if (!written) return;
        assertLocation();
        held.throwIfCompromised();
        const current = await inspectLockAt(file);
        if (current.status === "valid" && current.lock.id === lock.id && lockStamp(file) === written) {
          assertLocation();
          held.throwIfCompromised();
          await fs.rm(file, { force: true });
        }
      },
      async () => {
        const error = await releaseGuard(held);
        if (error) throw error;
      },
    );
  };
  try {
    try {
      guard = await acquireGuard(file, assertLocation);
    } catch (error) {
      if (!isLockHeldError(error)) throw error;
      assertLocation();
      throw await describeHeldLock(file);
    }

    assertLocation();
    const original = lockStamp(file);
    const inspection = await inspectLockAt(file);
    if (inspection.status === "unreadable") {
      throw new Error(
        "pi-sync lock metadata is unreadable. Verify no sync or remote write is pending before /sync unlock --stale.",
      );
    }
    if (inspection.status === "valid") {
      const owner = lockOwner(inspection.lock);
      if (owner !== "exited") throw busyError(inspection.lock, owner);
      if (!(reclaimStale ?? supportsRecovery(command)) || !canReclaim(inspection.lock)) {
        throw new Error(
          `pi-sync lock is stale. ${describeLock(inspection.lock)} Verify no remote write is pending before /sync unlock --stale. Unlock does not recover a merge.`,
        );
      }
      guard.throwIfCompromised();
      const rechecked = await inspectLockAt(file);
      if (
        rechecked.status !== "valid" ||
        rechecked.lock.id !== inspection.lock.id ||
        !canReclaim(rechecked.lock) ||
        !isStaleLock(rechecked.lock) ||
        !original ||
        lockStamp(file) !== original
      ) {
        throw new Error("pi-sync lock changed during recovery; retry.");
      }
      assertLocation();
      guard.throwIfCompromised();
      await fs.rm(file);
    }

    assertLocation();
    guard.throwIfCompromised();
    const contents = Buffer.from(JSON.stringify(lock, null, "\t"));
    await fs.writeFile(file, contents, { flag: "wx" });
    written = lockStamp(file);
    if (!written) throw new Error("Pi Sync lost its operation lock.");
    guard.throwIfCompromised();
    const held = guard;
    let active = true;
    const ownsLock = () => {
      if (!active || held.isCompromised()) return false;
      try {
        held.throwIfCompromised();
        return lockStamp(file) === written;
      } catch {
        return false;
      }
    };
    return {
      path: file,
      contents,
      active: ownsLock,
      release: async () => {
        active = false;
        await release();
      },
    };
  } catch (error) {
    return withCleanup(async () => {
      throw error;
    }, release);
  }
}

export async function inspectLock(): Promise<LockInspection> {
  return inspectLockAt(lockPath());
}

async function inspectLockAt(file: string): Promise<LockInspection> {
  try {
    if (!lockStamp(file)) return { status: "missing" };
    const text = await fs.readFile(file, "utf8");
    if (text.trim().length === 0) return { status: "unreadable" };
    const parsed = JSON.parse(text) as unknown;
    return isLockFile(parsed) ? { status: "valid", lock: parsed } : { status: "unreadable" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    if (error instanceof SyntaxError) return { status: "unreadable" };
    throw error;
  }
}

export async function readLock(): Promise<LockFile | undefined> {
  const inspection = await inspectLock();
  return inspection.status === "valid" ? inspection.lock : undefined;
}

export async function lockFileExists(): Promise<boolean> {
  try {
    await fs.stat(lockPath());
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function isLockGuardHeld() {
  return lockfile.check(lockPath(), {
    fs: LOCKFILE_FS_ADAPTER,
    lockfilePath: `${lockPath()}.guard`,
    realpath: false,
    stale: LOCK_GUARD_STALE_MS,
  });
}

export function lockOwner(lock: LockFile) {
  try {
    return processExists(lock.pid) ? "live" : "exited";
  } catch {
    return "unverified";
  }
}

export function isStaleLock(lock: LockFile) {
  return lockOwner(lock) === "exited";
}

export async function unlock(ctx: ExtensionCommandContext, options: CommandOptions) {
  throwIfAborted(options.signal);
  await ensureStateDir();
  throwIfAborted(options.signal);
  const { file, assertLocation } = lockLocation();
  let guard: Guard;
  try {
    guard = await acquireGuard(file, assertLocation);
  } catch (error) {
    if (!isLockHeldError(error)) throw error;
    engineHost().operationNotice(ctx, { kind: "held", message: (await describeHeldLock(file)).message });
    return;
  }

  let failed = false;
  let failure: unknown;
  try {
    await unlockGuarded(ctx, options, file, guard);
  } catch (error) {
    failed = true;
    failure = error;
  }
  const releaseError = await releaseGuard(guard);
  if (releaseError && !failed) {
    failed = true;
    failure = releaseError;
  }
  if (failed) throw failure;
}

async function unlockGuarded(ctx: ExtensionCommandContext, options: CommandOptions, file: string, guard: Guard) {
  throwIfAborted(options.signal);
  guard.throwIfCompromised();
  const original = lockStamp(file);
  const inspection = await inspectLockAt(file);
  throwIfAborted(options.signal);
  if (inspection.status === "missing") {
    engineHost().operationNotice(ctx, { kind: "missing" });
    return;
  }
  if (inspection.status === "unreadable" && !options.stale) {
    engineHost().operationNotice(ctx, { kind: "unreadable" });
    return;
  }
  if (inspection.status === "valid" && !isStaleLock(inspection.lock)) {
    engineHost().operationNotice(ctx, { kind: "live" });
    return;
  }
  const current = await inspectLockAt(file);
  throwIfAborted(options.signal);
  if (
    !original ||
    lockStamp(file) !== original ||
    current.status !== inspection.status ||
    (current.status === "valid" &&
      (inspection.status !== "valid" || current.lock.id !== inspection.lock.id || !isStaleLock(current.lock)))
  ) {
    engineHost().operationNotice(ctx, { kind: "changed" });
    return;
  }
  guard.throwIfCompromised();
  await fs.rm(file);
  if (!options.signal?.aborted) {
    const kind = inspection.status === "valid" ? "stale" : "unreadable";
    engineHost().operationNotice(ctx, { kind: "removed", previous: kind });
  }
}

async function releaseGuard(guard: Guard) {
  try {
    await guard.release();
    return undefined;
  } catch (error) {
    return guard.isCompromised() ? undefined : error;
  }
}

function guardFilesystem(assertGuard: () => void, created: () => void, beforeRemoval: () => Promise<void>) {
  const { mkdir, rmdirSync, stat, utimes } = LOCKFILE_FS_ADAPTER;
  let removal: Promise<void> | undefined;
  function check(callback: (error: NodeJS.ErrnoException) => void, action = assertGuard) {
    try {
      action();
      return true;
    } catch (error) {
      callback(error as NodeJS.ErrnoException);
      return false;
    }
  }
  const adapter = {
    ...LOCKFILE_FS_ADAPTER,
    mkdir: (file: string, callback: (error: NodeJS.ErrnoException | null) => void) => {
      if (!check(callback)) return;
      mkdir(file, (error) => {
        if (!error && !check(callback, created)) return;
        callback(error);
      });
    },
    rmdir: (file: string, callback: (error: NodeJS.ErrnoException | null) => void) => {
      removal = beforeRemoval().then(() => {
        assertGuard();
        return fs.rmdir(file);
      });
      removal.then(() => callback(null), callback);
    },
    rmdirSync: (...args: Parameters<typeof rmdirSync>) => {
      assertGuard();
      return rmdirSync(...args);
    },
    stat: (file: string, callback: (error: NodeJS.ErrnoException | null, stats?: Stats) => void) => {
      if (check(callback)) stat(file, callback);
    },
    utimes: (...args: Parameters<typeof utimes>) => {
      if (check(args[3])) utimes(...args);
    },
  };
  return { adapter, waitForProbeCleanup: () => removal?.catch(() => {}) };
}

async function acquireGuard(file: string, assertLocation: () => void): Promise<Guard> {
  let compromisedError: Error | undefined;
  const guardPath = `${file}.guard`;
  let ownedIdentity: (() => string) | undefined;
  const stamp = (info: BigIntStats) => `${info.dev}:${info.ino}:${info.birthtimeNs}`;
  const guardIdentity = (requireExpired = false) => {
    const info = lstatSync(guardPath, { bigint: true, throwIfNoEntry: false });
    if (requireExpired && (!info || Number(info.mtimeMs) >= Date.now() - LOCK_GUARD_STALE_MS))
      throw Object.assign(new Error("Pi Sync operation guard is active."), { code: "ELOCKED" });
    if (!info?.isDirectory()) throw new Error("Pi Sync lost its operation guard.");
    return stamp(info);
  };
  const assertGuard = () => {
    assertLocation();
    if (ownedIdentity && guardIdentity() !== ownedIdentity()) throw new Error("Pi Sync operation guard changed.");
  };
  const beforeRemoval = async () => {
    if (ownedIdentity) return;
    assertLocation();
    const expired = guardIdentity(true);
    const current = await inspectLockAt(file);
    if ((current.status === "valid" && !isStaleLock(current.lock)) || guardIdentity(true) !== expired)
      throw Object.assign(new Error("Pi Sync operation guard is active."), { code: "ELOCKED" });
  };
  const created = () => {
    assertLocation();
    const identity = guardIdentity();
    ownedIdentity = () => identity;
  };
  const { adapter, waitForProbeCleanup } = guardFilesystem(assertGuard, created, beforeRemoval);
  const unlock = await lockfile
    .lock(file, {
      fs: adapter,
      lockfilePath: guardPath,
      realpath: false,
      stale: LOCK_GUARD_STALE_MS,
      update: LOCK_GUARD_UPDATE_MS,
      onCompromised: (error) => {
        compromisedError = error;
      },
    })
    .catch(async (error) => {
      await waitForProbeCleanup();
      throw error;
    });
  let unpin: (() => void) | undefined;
  const release = () => unlock().finally(unpin);
  try {
    assertGuard();
    if (process.platform === "darwin") {
      const fd = openSync(guardPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      unpin = () => closeSync(fd);
      const pinned = () => stamp(fstatSync(fd, { bigint: true }));
      if (pinned() !== ownedIdentity?.()) throw new Error("Pi Sync operation guard changed.");
      ownedIdentity = pinned;
      assertGuard();
    }
  } catch (error) {
    await release().catch(() => {});
    throw error;
  }
  return {
    release,
    throwIfCompromised: () => {
      if (compromisedError) throw compromisedError;
      assertGuard();
    },
    isCompromised: () => compromisedError !== undefined,
  };
}

function busyError(lock: LockFile, owner: "live" | "unverified") {
  const reason = owner === "live" ? "pi-sync is already running" : "Pi Sync cannot verify the lock owner";
  return Object.assign(new Error(`${reason}. ${describeLock(lock)} Wait, then retry.`), { code: "ELOCKED" });
}

async function describeHeldLock(file: string) {
  const inspection = await inspectLockAt(file);
  if (inspection.status === "valid") {
    const owner = lockOwner(inspection.lock);
    if (owner === "unverified") return busyError(inspection.lock, owner);
    const reason =
      owner === "exited"
        ? "pi-sync lock owner exited; retry shortly while the lock guard expires."
        : "Pi-sync is currently running. Wait, then retry.";
    return Object.assign(new Error(`${reason} ${describeLock(inspection.lock)}`), { code: "ELOCKED" });
  }
  return Object.assign(
    new Error("Pi-sync is currently running (lock metadata is unreadable or still being written). Wait, then retry."),
    { code: "ELOCKED" },
  );
}

function isLockHeldError(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ELOCKED";
}

function isLockFile(value: unknown): value is LockFile {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const lock = value as Partial<LockFile>;
  return (
    (lock.version === undefined || lock.version === 2) &&
    typeof lock.id === "string" &&
    lock.id.length > 0 &&
    Number.isInteger(lock.pid) &&
    (lock.pid ?? 0) > 0 &&
    (lock.pid ?? 0) <= MAX_PROCESS_ID &&
    typeof lock.command === "string" &&
    lock.command.length > 0 &&
    typeof lock.startedAt === "string" &&
    Number.isFinite(Date.parse(lock.startedAt))
  );
}
