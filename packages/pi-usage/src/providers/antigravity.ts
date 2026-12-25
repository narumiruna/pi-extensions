import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asObject } from "../as-object.js";
import type { UsageBucket, UsageReport } from "../types.js";

export interface AntigravityUsageBucketPayload {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  window?: unknown;
  remaining_fraction?: unknown;
  remainingFraction?: unknown;
  remaining?: unknown;
  reset_time?: unknown;
  resetTime?: unknown;
}

export interface AntigravityUsageGroupPayload {
  name?: unknown;
  description?: unknown;
  buckets?: unknown;
}

export interface AntigravityUsagePayload {
  status?: unknown;
  event?: unknown;
  result?: unknown;
  command?: unknown;
  data?: unknown;
}

const FIVE_HOUR_WINDOW_MINUTES = 300;
const WEEKLY_WINDOW_MINUTES = 10_080;
const USAGE_CACHE_TTL_MS = 60_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const WINDOW_RANK: Record<string, number> = { "5h": 0, weekly: 1 };

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function firstString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = asString(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

function windowMinutesForTag(windowTag: string): number | undefined {
  if (windowTag === "5h") return FIVE_HOUR_WINDOW_MINUTES;
  if (windowTag === "weekly") return WEEKLY_WINDOW_MINUTES;
  return undefined;
}

function normalizeResetTime(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : undefined;
}

function parseBucket(
  raw: unknown,
  groupId: string,
  groupLabel: string,
): { bucket: UsageBucket; rank: number } | undefined {
  const record = asObject(raw);
  if (!record) return undefined;
  const remainingFraction =
    asNumber(record.remaining_fraction) ?? asNumber(record.remainingFraction) ?? asNumber(record.remaining);
  const label = firstString(record, ["name", "id"]);
  if (remainingFraction === undefined || !label) return undefined;

  const clamped = Math.max(0, Math.min(1, remainingFraction));
  const remaining = Math.round(clamped * 1000) / 10;
  const used = Math.round((1 - clamped) * 1000) / 10;
  const windowTag = firstString(record, ["window"]) ?? "unknown";
  const id = asString(record.id) ?? `${groupId}:${windowTag}`;
  const resetsAt = normalizeResetTime(firstString(record, ["reset_time", "resetTime"]));
  const windowMinutes = windowMinutesForTag(windowTag);

  return {
    rank: WINDOW_RANK[windowTag] ?? 9,
    bucket: {
      id,
      label: windowTag === "5h" ? "5h limit" : windowTag === "weekly" ? "Weekly limit" : label,
      groupId,
      groupLabel,
      used,
      remaining,
      limit: 100,
      unit: "percent",
      ...(windowMinutes !== undefined ? { windowMinutes } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    },
  };
}

export function normalizeAntigravityUsagePayload(payload: AntigravityUsagePayload, capturedAt: number): UsageReport {
  const root = asObject(payload);
  if (!root) throw new Error("Antigravity usage response was not an object.");

  const inner = root.event !== undefined ? asObject(root.result) : root;
  if (!inner) throw new Error("Antigravity usage envelope carried no result object.");

  const status = (firstString(inner, ["status"]) ?? "").toUpperCase();
  if (status && status !== "SUCCESS" && status !== "OK") {
    throw new Error(`Antigravity reported status ${status}.`);
  }

  const command = asObject(inner.command);
  if (command?.name !== "usage") {
    throw new Error("Antigravity payload is not a /usage command result.");
  }

  const data = asObject(command.data) ?? asObject(inner.data);
  const rawGroups = data && Array.isArray(data.groups) ? data.groups : undefined;
  if (!rawGroups) throw new Error("Antigravity /usage payload had no quota groups.");

  const buckets: UsageBucket[] = [];
  for (const rawGroup of rawGroups) {
    const group = asObject(rawGroup);
    if (!group) continue;
    const groupLabel = asString(group.name);
    if (!groupLabel) continue;
    const groupId = slugify(groupLabel) || "group";
    const rawBuckets = Array.isArray(group.buckets) ? group.buckets : [];
    const parsed = rawBuckets
      .map((entry) => parseBucket(entry, groupId, groupLabel))
      .filter((entry): entry is { bucket: UsageBucket; rank: number } => entry !== undefined)
      .sort((a, b) => a.rank - b.rank);
    for (const item of parsed) buckets.push(item.bucket);
  }

  if (buckets.length === 0) throw new Error("Antigravity /usage payload contained no quota buckets.");

  return {
    providerId: "antigravity",
    providerName: "Antigravity",
    capturedAt,
    source: "agy-cli-usage",
    semantics: {
      kind: "consumer-subscription",
      label: "Antigravity 5h and weekly quota",
    },
    buckets,
    metrics: [],
  };
}

function bridgeUsageCachePath(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
  return path.join(agentDir, "antigravity-bridge", "usage-cache.json");
}

function readCachedUsage(now: number): AntigravityUsagePayload | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(bridgeUsageCachePath(), "utf8")) as unknown;
    const record = asObject(parsed);
    if (!record || typeof record.raw !== "string" || typeof record.savedAt !== "number") return undefined;
    const age = now - record.savedAt;
    if (age < 0 || age >= USAGE_CACHE_TTL_MS) return undefined;
    return JSON.parse(record.raw) as AntigravityUsagePayload;
  } catch {
    return undefined;
  }
}

function resolveAgyBinary(): string {
  if (process.env.AGY_BIN) return process.env.AGY_BIN;
  const candidates = [path.join(os.homedir(), ".local", "bin", "agy"), "/usr/local/bin/agy"];
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* not installed here */
    }
  }
  return "agy";
}

export async function fetchAntigravityUsage(signal: AbortSignal, timeoutMs: number): Promise<UsageReport> {
  const now = Date.now();
  const cached = readCachedUsage(now);
  if (cached) {
    return normalizeAntigravityUsagePayload(cached, now);
  }

  const binary = resolveAgyBinary();
  const effectiveTimeoutMs = Math.max(1_000, Math.min(timeoutMs, 35_000));
  const printTimeoutSec = Math.max(1, Math.ceil((effectiveTimeoutMs - 2_000) / 1000));

  const raw = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      binary,
      ["--print", "/usage", "--output-format", "json", "--print-timeout", `${printTimeoutSec}s`],
      {
        timeout: effectiveTimeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        signal,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          reject(new Error(`Failed to run agy /usage: ${error.message}`));
          return;
        }
        resolve(stdout);
      },
    );
    child.stdin?.end();
  });

  const payload = JSON.parse(raw) as AntigravityUsagePayload;
  return normalizeAntigravityUsagePayload(payload, Date.now());
}
