import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { asObject } from "./as-object.js";
import { abortError, UsageRateLimitError } from "./core.js";
import type { UsageReport } from "./types.js";
import { copyValidatedReport } from "./usage-api.js";

const USAGE_CACHE_FILE = "pi-usage.cache.json";
const USAGE_CACHE_VERSION = 2;
const LOCK_STALE_MS = 10_000;
const LOCK_RETRY_MS = 100;
const WRITE_LOCK_TIMEOUT_MS = 1_000;

type SharedValue = { report: UsageReport } | { retryAt: number; revision: string };
type SharedEntry = { createdAt: number } & SharedValue;
type SharedUsage = { report: UsageReport; createdAt: number };
type HeldLock = { holders: number; unlock: () => void };

const heldLocks = new Map<string, HeldLock>();

export function usageCachePath(): string {
  return join(getAgentDir(), USAGE_CACHE_FILE);
}

function resetPath(accountId: string): string {
  return `${usageCachePath()}.${createHash("sha256").update(accountId).digest("hex")}.reset`;
}

export function codexCacheGeneration(accountId: string): string | undefined {
  try {
    return readFileSync(resetPath(accountId), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "" : undefined;
  }
}

export function resetCodexCache(accountId: string): boolean {
  const path = resetPath(accountId);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeAtomic(path, randomUUID());
    return true;
  } catch {
    return false;
  }
}

type QueryOptions = {
  key: string;
  accountKey?: string;
  providerId?: string;
  secrets?: readonly string[];
  ttlMs: number;
  reusableSince: number;
  ignoreEarlierRateLimit: boolean;
  discardOnFailure: boolean;
  deadlineAt: number;
  signal: AbortSignal;
  query: (onRateLimit: (retryAt: number) => void) => Promise<UsageReport>;
  validate?: () => Promise<void>;
  checkCurrent?: () => void;
};

export async function querySharedUsage(options: QueryOptions): Promise<SharedUsage> {
  const { key, accountKey = key, ttlMs, signal } = options;
  const path = usageCachePath();
  const limitKey = `limit:${accountKey}`;
  let observedLimit: string | undefined;
  const reuse = (): SharedUsage | undefined => {
    const entries = readEntries(path, ttlMs);
    const entry = entries.get(key);
    if (
      entry &&
      "report" in entry &&
      entry.createdAt > options.reusableSince &&
      (!options.providerId || entry.report.providerId === options.providerId)
    )
      return entry;
    const limit = entries.get(limitKey);
    if (!limit || !("retryAt" in limit)) return undefined;
    if (options.ignoreEarlierRateLimit && limit.createdAt <= options.reusableSince) {
      observedLimit = limit.revision;
      return undefined;
    }
    const minutes = Math.max(1, Math.ceil((limit.retryAt - Date.now()) / 60_000));
    throw new UsageRateLimitError(`Rate limited (429). Next automatic try in ${minutes}m.`, limit.retryAt);
  };

  const reused = reuse();
  if (reused) return reused;
  const release = await acquireLock(`${path}.${accountKey}`, options.deadlineAt, signal);
  try {
    const refreshedElsewhere = reuse();
    if (refreshedElsewhere) return refreshedElsewhere;
    const createdAt = Date.now();
    let retryAt = 0;
    const onRateLimit = (until: number) => {
      retryAt = Math.max(retryAt, until);
    };
    const saveLimit = (failed: boolean) =>
      updateEntries(path, ttlMs, (entries) => {
        const previous = entries.get(limitKey);
        const previousRetry = previous && "retryAt" in previous ? previous.retryAt : 0;
        observedLimit = randomUUID();
        entries.set(limitKey, {
          createdAt: Math.max(createdAt, previous?.createdAt ?? 0),
          retryAt: Math.max(previousRetry, retryAt),
          revision: observedLimit,
        });
        if (failed && (entries.get(key)?.createdAt ?? 0) <= createdAt) entries.delete(key);
        return true;
      });
    const publish = (report?: UsageReport) =>
      updateEntries(
        path,
        ttlMs,
        (entries) => {
          signal.throwIfAborted();
          options.checkCurrent?.();
          if ((entries.get(key)?.createdAt ?? 0) > createdAt) return false;
          const limit = entries.get(limitKey);
          if (limit && (!("retryAt" in limit) || limit.revision !== observedLimit || limit.createdAt > createdAt))
            return false;
          const stored = report && forStorage(report, options.secrets ?? []);
          if (stored) entries.set(key, { createdAt, report: stored });
          else entries.delete(key);
          if (report && !retryAt && options.ignoreEarlierRateLimit && limit) entries.delete(limitKey);
          return true;
        },
        options.validate,
      );
    let report: UsageReport;
    try {
      report = await options.query(onRateLimit);
    } catch (error) {
      if (error instanceof UsageRateLimitError) onRateLimit(error.retryAt);
      if (retryAt) await saveLimit(true);
      else if (options.discardOnFailure && !signal.aborted) await publish();
      throw error;
    }
    if (retryAt) await saveLimit(false);
    await publish(report);
    return { report, createdAt };
  } finally {
    release?.();
  }
}

function readEntries(path: string, ttlMs: number): Map<string, SharedEntry> {
  const entries = new Map<string, SharedEntry>();
  let document: Record<string, unknown> | undefined;
  try {
    document = asObject(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return entries;
  }
  if (document?.version !== USAGE_CACHE_VERSION) return entries;
  const now = Date.now();
  for (const [key, value] of Object.entries(asObject(document.entries) ?? {})) {
    const entry = asObject(value);
    if (typeof entry?.createdAt !== "number" || !Number.isSafeInteger(entry.createdAt) || entry.createdAt > now)
      continue;
    const { createdAt } = entry;
    if (key.startsWith("limit:")) {
      if (
        typeof entry.retryAt === "number" &&
        Number.isFinite(entry.retryAt) &&
        entry.retryAt > now &&
        typeof entry.revision === "string"
      ) {
        entries.set(key, { createdAt, retryAt: entry.retryAt, revision: entry.revision });
      }
    } else if (now - createdAt < ttlMs) {
      try {
        entries.set(key, { createdAt, report: copyValidatedReport(entry.report as UsageReport, 1) });
      } catch {}
    }
  }
  return entries;
}

function forStorage(report: UsageReport, secrets: readonly string[]): UsageReport | undefined {
  const containsSecret = (value: unknown): boolean => {
    if (typeof value === "string") return secrets.some((secret) => secret && value.includes(secret));
    return !!value && typeof value === "object" && Object.values(value).some(containsSecret);
  };
  const stored = { ...report };
  if (containsSecret(stored.accountLabel)) delete stored.accountLabel;
  return containsSecret(stored) ? undefined : stored;
}

async function updateEntries(
  path: string,
  ttlMs: number,
  update: (entries: Map<string, SharedEntry>) => boolean,
  validate?: () => Promise<void>,
): Promise<void> {
  const release = await acquireLock(path, Date.now() + WRITE_LOCK_TIMEOUT_MS, undefined, validate);
  if (!release) return;
  try {
    const entries = readEntries(path, ttlMs);
    if (!update(entries)) return;
    const document = { version: USAGE_CACHE_VERSION, entries: Object.fromEntries(entries) };
    try {
      writeAtomic(path, `${JSON.stringify(document)}\n`);
    } catch {}
  } finally {
    release();
  }
}

function writeAtomic(path: string, contents: string): void {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryPath, contents, { flag: "wx", mode: 0o600 });
    renameSync(temporaryPath, path);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}

async function acquireLock(
  path: string,
  deadlineAt: number,
  signal?: AbortSignal,
  beforeAttempt?: () => Promise<void>,
): Promise<(() => void) | undefined> {
  while (true) {
    if (beforeAttempt) await beforeAttempt();
    if (signal?.aborted) throw abortError();
    const held = heldLocks.get(path);
    if (held) {
      held.holders += 1;
      return () => releaseLock(path, held);
    }
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const unlock = lockfile.lockSync(path, {
        realpath: false,
        stale: LOCK_STALE_MS,
        onCompromised: () => heldLocks.delete(path),
      });
      const lock = { holders: 1, unlock };
      heldLocks.set(path, lock);
      return () => releaseLock(path, lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ELOCKED") return undefined;
    }
    const remainingMs = deadlineAt - Date.now();
    await new Promise((resolve) => setTimeout(resolve, Math.min(LOCK_RETRY_MS, remainingMs)));
    if (Date.now() >= deadlineAt) {
      if (!signal) return undefined;
      throw new Error("Timed out waiting for another Pi process to refresh usage.");
    }
  }
}

function releaseLock(path: string, lock: HeldLock): void {
  lock.holders -= 1;
  if (lock.holders > 0) return;
  if (heldLocks.get(path) === lock) heldLocks.delete(path);
  try {
    lock.unlock();
  } catch {
    return;
  }
}
