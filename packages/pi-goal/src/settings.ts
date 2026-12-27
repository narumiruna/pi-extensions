import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { MAX_GOAL_WAIT_DELAY_MS, MIN_GOAL_WAIT_DELAY_MS } from "./wait.js";

export const GOAL_SETTINGS_FILE = "pi-goal.json";

export type ContinuationLimit = number | null;

export interface GoalSettings {
  retryUsageLimits: boolean;
  defaultWaitDelayMs: number | null;
  rpc: {
    enabled: boolean;
  };
  finalReport: {
    enabled: boolean;
    template?: string;
  };
  continuationLimits: {
    automaticTurns: ContinuationLimit;
    noProgressTurns: ContinuationLimit;
  };
}

export const DEFAULT_GOAL_SETTINGS: GoalSettings = {
  retryUsageLimits: false,
  defaultWaitDelayMs: 300_000,
  rpc: { enabled: false },
  finalReport: { enabled: true },
  continuationLimits: { automaticTurns: 25, noProgressTurns: 3 },
};

export type GoalSettingsLoadResult =
  { kind: "missing" } | { kind: "invalid"; reason: string } | { kind: "loaded"; settings: GoalSettings };

export type GoalSettingsLoadIssue = Extract<GoalSettingsLoadResult, { kind: "invalid" }>;

interface GoalSettingsSaveFileSystem {
  mkdirSync: typeof mkdirSync;
  writeFileSync: typeof writeFileSync;
  renameSync: typeof renameSync;
  rmSync: typeof rmSync;
}

export function normalizeGoalSettings(value: unknown): GoalSettings | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;

  const retryUsageLimits = Object.hasOwn(value, "retryUsageLimits")
    ? Reflect.get(value, "retryUsageLimits")
    : DEFAULT_GOAL_SETTINGS.retryUsageLimits;
  if (typeof retryUsageLimits !== "boolean") return undefined;

  const defaultWaitDelayMs = Object.hasOwn(value, "defaultWaitDelayMs")
    ? Reflect.get(value, "defaultWaitDelayMs")
    : DEFAULT_GOAL_SETTINGS.defaultWaitDelayMs;
  if (!isDefaultWaitDelay(defaultWaitDelayMs)) return undefined;

  const rpcValue = Object.hasOwn(value, "rpc") ? Reflect.get(value, "rpc") : undefined;
  if (rpcValue !== undefined && (typeof rpcValue !== "object" || rpcValue === null || Array.isArray(rpcValue))) {
    return undefined;
  }
  const rpcEnabled =
    rpcValue && Object.hasOwn(rpcValue, "enabled")
      ? Reflect.get(rpcValue, "enabled")
      : DEFAULT_GOAL_SETTINGS.rpc.enabled;
  if (typeof rpcEnabled !== "boolean") return undefined;

  const reportKey = Object.hasOwn(value, "finalReport") ? "finalReport" : "completionSummary";
  const finalReport = normalizeFinalReport(Object.hasOwn(value, reportKey) ? Reflect.get(value, reportKey) : {});
  if (!finalReport) return undefined;

  const continuationLimitsValue = Object.hasOwn(value, "continuationLimits")
    ? Reflect.get(value, "continuationLimits")
    : undefined;
  if (
    continuationLimitsValue !== undefined &&
    (typeof continuationLimitsValue !== "object" ||
      continuationLimitsValue === null ||
      Array.isArray(continuationLimitsValue))
  ) {
    return undefined;
  }
  const automaticTurns = continuationLimitsValue
    ? normalizeContinuationLimit(
        Reflect.get(continuationLimitsValue, "automaticTurns"),
        DEFAULT_GOAL_SETTINGS.continuationLimits.automaticTurns,
      )
    : DEFAULT_GOAL_SETTINGS.continuationLimits.automaticTurns;
  const noProgressTurns = continuationLimitsValue
    ? normalizeContinuationLimit(
        Reflect.get(continuationLimitsValue, "noProgressTurns"),
        DEFAULT_GOAL_SETTINGS.continuationLimits.noProgressTurns,
      )
    : DEFAULT_GOAL_SETTINGS.continuationLimits.noProgressTurns;
  if (automaticTurns === undefined || noProgressTurns === undefined) return undefined;

  return {
    retryUsageLimits,
    defaultWaitDelayMs,
    rpc: { enabled: rpcEnabled },
    finalReport,
    continuationLimits: { automaticTurns, noProgressTurns },
  };
}

export function isDefaultWaitDelay(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === "number" &&
      Number.isInteger(value) &&
      MIN_GOAL_WAIT_DELAY_MS <= value &&
      value <= MAX_GOAL_WAIT_DELAY_MS)
  );
}

function normalizeFinalReport(value: unknown): GoalSettings["finalReport"] | undefined {
  const report = ownRecord(value);
  if (!report) return undefined;
  const enabled = Object.hasOwn(report, "enabled") ? report.enabled : DEFAULT_GOAL_SETTINGS.finalReport.enabled;
  const path = Object.hasOwn(report, "template") ? report.template : undefined;
  if (typeof enabled !== "boolean" || (path !== undefined && typeof path !== "string")) return undefined;
  const template = path?.trim();
  return template ? { enabled, template } : { enabled };
}

function normalizeContinuationLimit(value: unknown, fallback: ContinuationLimit): ContinuationLimit | undefined {
  if (value === undefined) return fallback;
  if (value === null) return null;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function saveGoalSettings(
  settings: GoalSettings,
  settingsPath = join(getAgentDir(), GOAL_SETTINGS_FILE),
  overrides: Partial<GoalSettingsSaveFileSystem> = {},
) {
  const normalized = normalizeGoalSettings(settings);
  if (!normalized) throw new Error("Refusing to save invalid pi-goal settings.");

  let raw: Record<string, unknown> = {};
  try {
    const contents = readFileSync(settingsPath, "utf8");
    const parsed = JSON.parse(contents) as unknown;
    if (!normalizeGoalSettings(parsed)) {
      throw new Error(`${settingsPath}: invalid settings shape`);
    }
    raw = ownRecord(parsed) ?? {};
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") {
      throw new Error(`Cannot save invalid settings file: ${formatError(error)}`);
    }
  }

  const { completionSummary, ...current } = raw;
  const rpc = ownRecord(raw.rpc) ?? {};
  const continuationLimits = ownRecord(raw.continuationLimits) ?? {};
  const document = `${JSON.stringify(
    {
      ...current,
      retryUsageLimits: normalized.retryUsageLimits,
      defaultWaitDelayMs: normalized.defaultWaitDelayMs,
      rpc: { ...rpc, enabled: normalized.rpc.enabled },
      finalReport: {
        ...ownRecord(completionSummary),
        ...ownRecord(raw.finalReport),
        enabled: normalized.finalReport.enabled,
        template: normalized.finalReport.template,
      },
      continuationLimits: {
        ...continuationLimits,
        automaticTurns: normalized.continuationLimits.automaticTurns,
        noProgressTurns: normalized.continuationLimits.noProgressTurns,
      },
    },
    null,
    2,
  )}\n`;
  const fs = { mkdirSync, writeFileSync, renameSync, rmSync, ...overrides };
  const temporaryPath = join(dirname(settingsPath), `.${basename(settingsPath)}.${randomUUID()}.tmp`);
  try {
    fs.mkdirSync(dirname(settingsPath), { recursive: true });
    fs.writeFileSync(temporaryPath, document, { encoding: "utf8", flag: "wx" });
    fs.renameSync(temporaryPath, settingsPath);
  } finally {
    try {
      fs.rmSync(temporaryPath, { force: true });
    } catch {}
  }
}

export function readGoalSettings(settingsPath = join(getAgentDir(), GOAL_SETTINGS_FILE)): GoalSettingsLoadResult {
  let contents: string;
  try {
    contents = readFileSync(settingsPath, "utf8");
  } catch (error: unknown) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { kind: "missing" };
    }
    return { kind: "invalid", reason: `${settingsPath}: ${formatError(error)}` };
  }

  try {
    const settings = normalizeGoalSettings(JSON.parse(contents));
    return settings
      ? { kind: "loaded", settings }
      : { kind: "invalid", reason: `${settingsPath}: invalid settings shape` };
  } catch (error: unknown) {
    return { kind: "invalid", reason: `${settingsPath}: ${formatError(error)}` };
  }
}

function ownRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
