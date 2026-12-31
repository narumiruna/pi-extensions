import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { asObject } from "./as-object.js";
import { abortError, UsageRateLimitError } from "./core.js";
import type { UsageReport } from "./types.js";

const USAGE_CACHE_FILE = "pi-usage.cache.json";
const USAGE_CACHE_VERSION = 1;
const LOCK_STALE_MS = 10_000;
const LOCK_RETRY_MS = 100;
const WRITE_LOCK_TIMEOUT_MS = 1_000;

type SharedValue = { report: UsageReport } | { retryAt: number };
type SharedEntry = { createdAt: number } & SharedValue;
type SharedUsage = { report: UsageReport; createdAt: number };
type HeldLock = { holders: number; unlock: () => void };

const heldLocks = new Map<string, HeldLock>();

export function usageCachePath(): string {
  return join(getAgentDir(), USAGE_CACHE_FILE);
}

export async function querySharedUsage(options: {
  key: string;
  ttlMs: number;
  reusableSince: number;
  ignoreEarlierRateLimit: boolean;
  discardOnFailure: boolean;
  deadlineAt: number;
  signal: AbortSignal;
  query: () => Promise<UsageReport>;
}): Promise<SharedUsage> {
  const { key, ttlMs, signal } = options;
  const path = usageCachePath();
  const reuse = (): SharedUsage | undefined => {
    const entry = readEntries(path, ttlMs).get(key);
    if (!entry) return undefined;
    const recent = entry.createdAt > options.reusableSince;
    if ("report" in entry) return recent ? { report: entry.report, createdAt: entry.createdAt } : undefined;
    if (options.ignoreEarlierRateLimit && !recent) return undefined;
    const minutes = Math.max(1, Math.ceil((entry.retryAt - Date.now()) / 60_000));
    throw new UsageRateLimitError(`Rate limited (429). Next automatic try in ${minutes}m.`, entry.retryAt);
  };

  const reused = reuse();
  if (reused) return reused;
  const release = await acquireLock(`${path}.${key}`, options.deadlineAt, signal);
  try {
    const refreshedElsewhere = reuse();
    if (refreshedElsewhere) return refreshedElsewhere;
    const createdAt = Date.now();
    try {
      const report = await options.query();
      await updateEntry(path, key, ttlMs, createdAt, { report });
      return { report, createdAt };
    } catch (error) {
      if (error instanceof UsageRateLimitError) {
        await updateEntry(path, key, ttlMs, createdAt, { retryAt: error.retryAt });
      } else if (options.discardOnFailure && !signal.aborted) {
        await updateEntry(path, key, ttlMs, createdAt, undefined);
      }
      throw error;
    }
  } finally {
    release?.();
  }
}

export async function discardSharedReports(providerIds: readonly string[], ttlMs: number): Promise<void> {
  await updateEntries(usageCachePath(), ttlMs, (entries) => {
    let changed = false;
    for (const [key, entry] of entries) {
      if ("report" in entry && providerIds.includes(entry.report.providerId)) changed = entries.delete(key);
    }
    return changed;
  });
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
    if (typeof entry?.createdAt !== "number" || entry.createdAt > now) continue;
    const report = asObject(entry.report);
    const usable = report
      ? now - entry.createdAt < ttlMs && Array.isArray(report.buckets) && Array.isArray(report.metrics)
      : typeof entry.retryAt === "number" && entry.retryAt > now;
    if (usable) entries.set(key, entry as SharedEntry);
  }
  return entries;
}

async function updateEntry(
  path: string,
  key: string,
  ttlMs: number,
  createdAt: number,
  value: SharedValue | undefined,
): Promise<void> {
  await updateEntries(path, ttlMs, (entries) => {
    const existing = entries.get(key);
    if ((existing?.createdAt ?? 0) > createdAt) return false;
    if (!value) return existing !== undefined && "report" in existing && entries.delete(key);
    entries.set(key, { createdAt, ...value });
    return true;
  });
}

async function updateEntries(
  path: string,
  ttlMs: number,
  update: (entries: Map<string, SharedEntry>) => boolean,
): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  let release: (() => void) | undefined;
  try {
    release = await acquireLock(path, Date.now() + WRITE_LOCK_TIMEOUT_MS);
    const entries = readEntries(path, ttlMs);
    if (!update(entries)) return;
    const document = { version: USAGE_CACHE_VERSION, entries: Object.fromEntries(entries) };
    writeFileSync(temporaryPath, `${JSON.stringify(document)}\n`, { flag: "wx", mode: 0o600 });
    renameSync(temporaryPath, path);
  } catch {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  } finally {
    release?.();
  }
}

async function acquireLock(path: string, deadlineAt: number, signal?: AbortSignal): Promise<(() => void) | undefined> {
  while (true) {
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
    if (Date.now() >= deadlineAt) throw new Error("Timed out waiting for another Pi process to refresh usage.");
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
