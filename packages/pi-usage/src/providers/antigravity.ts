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
const MAX_OUTPUT_BYTES = 1024 * 1024;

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
  const label = firstString(record, ["name", "id", "window"]);
  if (remainingFraction === undefined || !label) return undefined;

  const clamped = Math.max(0, Math.min(1, remainingFraction));
  const remainingTenths = Math.round(clamped * 1000);
  const remaining = remainingTenths / 10;
  const used = (1000 - remainingTenths) / 10;
  const windowTag = firstString(record, ["window"]) ?? "unknown";
  const id = asString(record.id) ?? `${groupId}:${windowTag}`;
  const resetsAt = normalizeResetTime(firstString(record, ["reset_time", "resetTime"]));
  const windowMinutes = windowMinutesForTag(windowTag);

  return {
    rank: windowMinutes ?? Number.MAX_SAFE_INTEGER,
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
  const groupIds = new Set<string>();
  for (const rawGroup of rawGroups) {
    const group = asObject(rawGroup);
    if (!group) continue;
    const groupLabel = asString(group.name);
    if (!groupLabel) continue;
    const slug = slugify(groupLabel) || "group";
    const groupId = groupIds.has(slug) ? `${slug}:${groupIds.size}` : slug;
    groupIds.add(groupId);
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

function resolveAgyBinary(): string {
  const configured = process.env.AGY_BIN;
  if (configured) {
    if (path.isAbsolute(configured) && (process.platform !== "win32" || path.parse(configured).root.length >= 3)) {
      return configured;
    }
  } else if (process.platform !== "win32") {
    for (const candidate of [path.join(os.homedir(), ".local", "bin", "agy"), "/usr/local/bin/agy"]) {
      if (!path.isAbsolute(candidate)) continue;
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {}
    }
  }
  throw new Error("Set AGY_BIN to an absolute path to agy.");
}

export async function fetchAntigravityUsage(signal: AbortSignal, timeoutMs: number): Promise<UsageReport> {
  const binary = resolveAgyBinary();
  const effectiveTimeoutMs = Math.max(1, Math.min(timeoutMs, 35_000));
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
          if (error.name === "AbortError") reject(error);
          else if (error.code === "ENOENT") reject(new Error("Antigravity CLI not found. Check AGY_BIN."));
          else reject(new Error("Failed to run agy /usage. Check your Antigravity CLI login."));
          return;
        }
        resolve(stdout);
      },
    );
    child.stdin?.end();
  });

  let payload: AntigravityUsagePayload;
  try {
    payload = JSON.parse(raw) as AntigravityUsagePayload;
  } catch {
    throw new Error("Antigravity CLI returned invalid JSON.");
  }
  return normalizeAntigravityUsagePayload(payload, Date.now());
}
