import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  type Stats,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { asObject } from "./as-object.js";
import { isBoundedProviderId } from "./provider-id.js";
import type { UsageBucket, UsageMetric, UsageReport, UsageSemanticsKind, UsageUnit } from "./types.js";

export const USAGE_CACHE_VERSION = 1;
export const MAX_USAGE_CACHE_FILE_BYTES = 128 * 1024;
export const MAX_PERSISTED_ENTRIES_PER_PROVIDER = 8;

const SALT_FILE_NAME = ".salt";
const SALT_BYTES = 32;
const MAX_SALT_FILE_BYTES = 256;
const SAFE_PROVIDER_FILENAME_RE = /^[a-z0-9_-]{1,128}$/u;
const HASHED_PROVIDER_FILENAME_PREFIX = "sha256.";
const HEX_SALT_RE = /^[0-9a-f]{64}$/iu;
const SEMANTICS_KINDS = new Set<UsageSemanticsKind>(["consumer-subscription", "api-key", "project"]);
const USAGE_UNITS = new Set<UsageUnit>(["percent", "usd", "currency", "count"]);
const NOFOLLOW_FLAG = constants.O_NOFOLLOW ?? 0;
// Opening a FIFO without a writer would otherwise block before the file-type check.
const NONBLOCK_FLAG = constants.O_NONBLOCK ?? 0;

export interface PersistedUsageCacheEntry {
  key: string;
  createdAt: number;
  expiresAt: number;
  report: UsageReport;
}

export interface UsageCacheStore {
  salt(create: boolean): Uint8Array | undefined;
  get(providerId: string, key: string, now?: number): PersistedUsageCacheEntry | undefined;
  set(providerId: string, entry: PersistedUsageCacheEntry, now?: number): void;
  delete(providerId: string, key: string, now?: number): void;
  deleteProvider(providerId: string): void;
  clear(): void;
}

export interface DiskUsageCacheStoreOptions {
  dir?: string;
  maxEntriesPerProvider?: number;
  maxFileBytes?: number;
}

interface PersistedUsageCacheDocument {
  version: typeof USAGE_CACHE_VERSION;
  providerId: string;
  entries: PersistedUsageCacheEntry[];
}

export function usageCacheDir(agentDir?: string): string {
  if (agentDir !== undefined) return join(agentDir, "cache", "usage");
  const configured = process.env.PI_USAGE_CACHE_DIR?.trim();
  if (configured) return resolve(configured);
  return join(getAgentDir(), "cache", "usage");
}

export function createDiskUsageCacheStore(options: DiskUsageCacheStoreOptions = {}): UsageCacheStore {
  const resolveDir = () => (options.dir !== undefined ? resolve(options.dir) : usageCacheDir());
  const maxEntries = options.maxEntriesPerProvider ?? MAX_PERSISTED_ENTRIES_PER_PROVIDER;
  const maxFileBytes = options.maxFileBytes ?? MAX_USAGE_CACHE_FILE_BYTES;
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw new Error("Persisted cache entry limit must be a positive integer.");
  }
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1024) {
    throw new Error("Persisted cache file size limit must be at least 1024 bytes.");
  }

  return {
    salt(create: boolean): Uint8Array | undefined {
      try {
        const dir = resolveDir();
        if (!inspectCacheDir(dir, create)) return undefined;
        const saltPath = join(dir, SALT_FILE_NAME);
        const existing = readSaltFile(saltPath);
        if (existing) return existing;
        if (!create) return undefined;
        const fresh = randomBytes(SALT_BYTES);
        try {
          const fd = openSync(
            saltPath,
            constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NOFOLLOW_FLAG,
            0o600,
          );
          try {
            const stats = fstatSync(fd);
            if (!stats.isFile() || !isSafePosixOwnerAndMode(stats, true)) {
              return undefined;
            }
            writeFileSync(fd, fresh.toString("hex"), "utf8");
          } finally {
            closeSync(fd);
          }
          return fresh;
        } catch (error) {
          if (isErrorCode(error, "EEXIST")) {
            return readSaltFile(saltPath);
          }
          return undefined;
        }
      } catch {
        return undefined;
      }
    },

    get(providerId: string, key: string, now = Date.now()): PersistedUsageCacheEntry | undefined {
      if (!key) return undefined;
      const dir = resolveDir();
      if (!inspectCacheDir(dir, false)) return undefined;
      const file = providerCacheFile(dir, providerId);
      if (!file) return undefined;
      const entries = readProviderEntries(file, providerId, maxFileBytes, now);
      return entries.find((entry) => entry.key === key);
    },

    set(providerId: string, entry: PersistedUsageCacheEntry, now = Date.now()): void {
      if (
        !entry.key ||
        !Number.isFinite(entry.createdAt) ||
        !Number.isFinite(entry.expiresAt) ||
        entry.expiresAt <= entry.createdAt ||
        entry.expiresAt <= now
      ) {
        return;
      }
      const dir = resolveDir();
      const file = providerCacheFile(dir, providerId);
      if (!file) return;
      try {
        if (!inspectCacheDir(dir, true)) return;
        if (!isWritableTargetFile(file)) return;
        const existing = readProviderEntries(file, providerId, maxFileBytes, now).filter(
          (candidate) => candidate.key !== entry.key,
        );
        existing.push(entry);
        const trimmed = existing.slice(-maxEntries);
        const document: PersistedUsageCacheDocument = {
          version: USAGE_CACHE_VERSION,
          providerId,
          entries: trimmed,
        };
        const serialized = JSON.stringify(document);
        if (Buffer.byteLength(serialized, "utf8") > maxFileBytes) {
          const single: PersistedUsageCacheDocument = {
            version: USAGE_CACHE_VERSION,
            providerId,
            entries: [entry],
          };
          const singleSerialized = JSON.stringify(single);
          if (Buffer.byteLength(singleSerialized, "utf8") > maxFileBytes) return;
          writeFileAtomic(file, singleSerialized);
          return;
        }
        writeFileAtomic(file, serialized);
      } catch {}
    },

    delete(providerId: string, key: string, now = Date.now()): void {
      if (!key) return;
      const dir = resolveDir();
      if (!inspectCacheDir(dir, false)) return;
      const file = providerCacheFile(dir, providerId);
      if (!file || !isRegularOwnerFile(file)) return;
      try {
        const existing = readProviderEntries(file, providerId, maxFileBytes, now);
        const remaining = existing.filter((candidate) => candidate.key !== key);
        if (remaining.length === 0) {
          if (isRegularOwnerFile(file)) rmSync(file, { force: true });
          return;
        }
        if (remaining.length === existing.length) return;
        const document: PersistedUsageCacheDocument = {
          version: USAGE_CACHE_VERSION,
          providerId,
          entries: remaining,
        };
        writeFileAtomic(file, JSON.stringify(document));
      } catch {}
    },

    deleteProvider(providerId: string): void {
      const dir = resolveDir();
      if (!inspectCacheDir(dir, false)) return;
      const file = providerCacheFile(dir, providerId);
      if (!file || !isRegularOwnerFile(file)) return;
      try {
        rmSync(file, { force: true });
      } catch {}
    },

    clear(): void {
      const dir = resolveDir();
      if (!inspectCacheDir(dir, false)) return;
      try {
        for (const name of readdirSync(dir)) {
          if (!name.endsWith(".json")) continue;
          const target = join(dir, name);
          if (!isRegularOwnerFile(target)) continue;
          rmSync(target, { force: true });
        }
      } catch {}
    },
  };
}

function providerCacheFile(dir: string, providerId: string): string | undefined {
  if (!isBoundedProviderId(providerId)) return undefined;
  const stem = SAFE_PROVIDER_FILENAME_RE.test(providerId)
    ? providerId
    : `${HASHED_PROVIDER_FILENAME_PREFIX}${createHash("sha256").update(providerId).digest("hex")}`;
  return join(dir, `${stem}.json`);
}

function isSafePosixOwnerAndMode(stats: Stats, ownerOnly: boolean): boolean {
  if (process.platform === "win32") return true;
  if (typeof process.getuid === "function" && stats.uid !== process.getuid()) return false;
  if (ownerOnly && (stats.mode & 0o077) !== 0) return false;
  return true;
}

function isStrictlyInside(targetPath: string, basePath: string): boolean {
  const rel = relative(basePath, targetPath);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function ancestorWalkAnchor(resolvedDir: string): string {
  const root = parse(resolvedDir).root;
  const candidates = [resolve(tmpdir()), resolve(homedir())];
  if (process.platform !== "win32") candidates.push("/tmp", "/var/tmp");
  let best = root;
  for (const candidate of candidates) {
    if (isStrictlyInside(resolvedDir, candidate) && candidate.length > best.length) {
      best = candidate;
    }
  }
  return best;
}

function inspectCacheDir(dir: string, create: boolean): boolean {
  try {
    const resolvedDir = resolve(dir);
    const anchor = ancestorWalkAnchor(resolvedDir);
    const rel = relative(anchor, resolvedDir);
    const segments = rel ? rel.split(sep).filter(Boolean) : [];
    if (segments.length === 0) {
      const stats = lstatSync(resolvedDir);
      return stats.isDirectory() && !stats.isSymbolicLink() && isSafePosixOwnerAndMode(stats, true);
    }
    let current = anchor;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      if (!segment) continue;
      current = join(current, segment);
      const isLeaf = index === segments.length - 1;
      let stats: Stats;
      try {
        stats = lstatSync(current);
      } catch (error) {
        if (!create || !isErrorCode(error, "ENOENT")) return false;
        try {
          mkdirSync(current, { mode: 0o700 });
        } catch (mkdirError) {
          if (!isErrorCode(mkdirError, "EEXIST")) return false;
        }
        stats = lstatSync(current);
      }
      if (!stats.isDirectory() || stats.isSymbolicLink()) return false;
      if (isLeaf && !isSafePosixOwnerAndMode(stats, true)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isRegularOwnerFile(filePath: string): boolean {
  try {
    const stats = lstatSync(filePath);
    return stats.isFile() && !stats.isSymbolicLink() && isSafePosixOwnerAndMode(stats, true);
  } catch {
    return false;
  }
}

function isWritableTargetFile(filePath: string): boolean {
  try {
    const stats = lstatSync(filePath);
    return stats.isFile() && !stats.isSymbolicLink() && isSafePosixOwnerAndMode(stats, true);
  } catch (error) {
    return isErrorCode(error, "ENOENT");
  }
}

function readRegularFileText(filePath: string, maxBytes: number): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, constants.O_RDONLY | NOFOLLOW_FLAG | NONBLOCK_FLAG);
    const stats = fstatSync(fd);
    if (!stats.isFile() || !isSafePosixOwnerAndMode(stats, true) || stats.size > maxBytes) return undefined;
    const buffer = Buffer.alloc(maxBytes + 1);
    let total = 0;
    while (total < buffer.length) {
      const bytesRead = readSync(fd, buffer, total, buffer.length - total, null);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > maxBytes) return undefined;
    return buffer.subarray(0, total).toString("utf8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

function readSaltFile(saltPath: string): Uint8Array | undefined {
  const text = readRegularFileText(saltPath, MAX_SALT_FILE_BYTES)?.trim();
  if (!text || !HEX_SALT_RE.test(text)) return undefined;
  const bytes = Buffer.from(text, "hex");
  return bytes.length === SALT_BYTES ? bytes : undefined;
}

function readProviderEntries(
  filePath: string,
  expectedProviderId: string,
  maxFileBytes: number,
  now: number,
): PersistedUsageCacheEntry[] {
  const text = readRegularFileText(filePath, maxFileBytes);
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const root = asObject(parsed);
  if (
    !root ||
    root.version !== USAGE_CACHE_VERSION ||
    root.providerId !== expectedProviderId ||
    !Array.isArray(root.entries)
  ) {
    return [];
  }
  const valid: PersistedUsageCacheEntry[] = [];
  for (const candidate of root.entries) {
    const entry = parsePersistedEntry(candidate, now);
    if (entry) valid.push(entry);
  }
  return valid;
}

function parsePersistedEntry(value: unknown, now: number): PersistedUsageCacheEntry | undefined {
  const obj = asObject(value);
  if (!obj) return undefined;
  const { key, createdAt, expiresAt, report } = obj;
  if (
    typeof key !== "string" ||
    !key ||
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt) ||
    typeof expiresAt !== "number" ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= createdAt ||
    createdAt > now ||
    expiresAt <= now
  ) {
    return undefined;
  }
  const parsedReport = parseUsageReport(report);
  if (!parsedReport) return undefined;
  return { key, createdAt, expiresAt, report: parsedReport };
}

function parseUsageReport(value: unknown): UsageReport | undefined {
  const obj = asObject(value);
  if (!obj) return undefined;
  const { providerId, providerName, capturedAt, source, semantics, accountLabel, buckets, metrics, notes } = obj;
  if (
    typeof providerId !== "string" ||
    !providerId ||
    typeof providerName !== "string" ||
    typeof capturedAt !== "number" ||
    !Number.isFinite(capturedAt) ||
    typeof source !== "string" ||
    !Array.isArray(buckets) ||
    !Array.isArray(metrics)
  ) {
    return undefined;
  }
  const sem = asObject(semantics);
  if (
    !sem ||
    typeof sem.kind !== "string" ||
    !SEMANTICS_KINDS.has(sem.kind as UsageSemanticsKind) ||
    typeof sem.label !== "string"
  ) {
    return undefined;
  }
  if (accountLabel !== undefined && typeof accountLabel !== "string") return undefined;
  if (notes !== undefined && (!Array.isArray(notes) || !notes.every((note) => typeof note === "string"))) {
    return undefined;
  }
  const parsedBuckets: UsageBucket[] = [];
  for (const item of buckets) {
    const parsed = parseUsageBucket(item);
    if (!parsed) return undefined;
    parsedBuckets.push(parsed);
  }
  const parsedMetrics: UsageMetric[] = [];
  for (const item of metrics) {
    const parsed = parseUsageMetric(item);
    if (!parsed) return undefined;
    parsedMetrics.push(parsed);
  }
  return {
    providerId,
    providerName,
    capturedAt,
    source,
    semantics: { kind: sem.kind as UsageSemanticsKind, label: sem.label },
    ...(accountLabel !== undefined ? { accountLabel } : {}),
    buckets: parsedBuckets,
    metrics: parsedMetrics,
    ...(notes !== undefined ? { notes: [...(notes as string[])] } : {}),
  };
}

function parseUsageBucket(value: unknown): UsageBucket | undefined {
  const obj = asObject(value);
  if (!obj) return undefined;
  const { id, label, groupId, groupLabel, modelKeys, used, remaining, limit, unit, period, windowMinutes, resetsAt } =
    obj;
  if (
    typeof id !== "string" ||
    typeof label !== "string" ||
    typeof unit !== "string" ||
    !USAGE_UNITS.has(unit as UsageUnit)
  ) {
    return undefined;
  }
  if (groupId !== undefined && typeof groupId !== "string") return undefined;
  if (groupLabel !== undefined && typeof groupLabel !== "string") return undefined;
  if (modelKeys !== undefined && (!Array.isArray(modelKeys) || !modelKeys.every((k) => typeof k === "string"))) {
    return undefined;
  }
  if (used !== undefined && (typeof used !== "number" || !Number.isFinite(used))) return undefined;
  if (remaining !== undefined && (typeof remaining !== "number" || !Number.isFinite(remaining))) return undefined;
  if (limit !== undefined && (typeof limit !== "number" || !Number.isFinite(limit))) return undefined;
  if (period !== undefined && typeof period !== "string") return undefined;
  if (windowMinutes !== undefined && (typeof windowMinutes !== "number" || !Number.isFinite(windowMinutes))) {
    return undefined;
  }
  if (resetsAt !== undefined && (typeof resetsAt !== "number" || !Number.isFinite(resetsAt))) return undefined;
  return {
    id,
    label,
    ...(groupId !== undefined ? { groupId } : {}),
    ...(groupLabel !== undefined ? { groupLabel } : {}),
    ...(modelKeys !== undefined ? { modelKeys: [...(modelKeys as string[])] } : {}),
    ...(used !== undefined ? { used } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(limit !== undefined ? { limit } : {}),
    unit: unit as UsageUnit,
    ...(period !== undefined ? { period } : {}),
    ...(windowMinutes !== undefined ? { windowMinutes } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  };
}

function parseUsageMetric(value: unknown): UsageMetric | undefined {
  const obj = asObject(value);
  if (!obj) return undefined;
  const { id, label, value: metricValue, unit, currency } = obj;
  if (typeof id !== "string" || typeof label !== "string") return undefined;
  if (typeof metricValue !== "string" && (typeof metricValue !== "number" || !Number.isFinite(metricValue))) {
    return undefined;
  }
  if (unit !== undefined && (typeof unit !== "string" || !USAGE_UNITS.has(unit as UsageUnit))) return undefined;
  if (currency !== undefined && typeof currency !== "string") return undefined;
  return {
    id,
    label,
    value: metricValue,
    ...(unit !== undefined ? { unit: unit as UsageUnit } : {}),
    ...(currency !== undefined ? { currency } : {}),
  };
}

function writeFileAtomic(filePath: string, content: string): void {
  if (!isWritableTargetFile(filePath)) {
    throw new Error("Refusing to write cache entry over an unsafe destination.");
  }
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  try {
    fd = openSync(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NOFOLLOW_FLAG, 0o600);
    const tmpStats = fstatSync(fd);
    if (!tmpStats.isFile() || !isSafePosixOwnerAndMode(tmpStats, true)) {
      throw new Error("Temporary cache file did not pass ownership and permission checks.");
    }
    writeFileSync(fd, content, "utf8");
    closeSync(fd);
    fd = undefined;
    if (!isWritableTargetFile(filePath)) {
      throw new Error("Refusing to replace an unsafe cache destination.");
    }
    renameSync(tmpPath, filePath);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
    try {
      rmSync(tmpPath, { force: true });
    } catch {}
    throw error;
  }
}

function isErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;
}
