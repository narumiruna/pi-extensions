import { asObject } from "../as-object.js";
import { sanitizeDisplayText } from "../core.js";
import type { UsageBucket, UsageMetric, UsageReport } from "../types.js";

export interface GoogleAIUltraModelUsagePayload {
  modelId?: unknown;
  usedPercentage?: unknown;
}

export interface GoogleAIUltraUsagePayload {
  remainingPercentage?: unknown;
  resetTime?: unknown;
  modelUsages?: unknown;
}

export function normalizeGoogleAIUltraUsagePayload(
  payload: GoogleAIUltraUsagePayload,
  capturedAt: number,
): UsageReport {
  const root = asObject(payload);
  if (!root) throw new Error("Google AI Ultra usage response must be a JSON object.");

  const hasRemaining = root.remainingPercentage !== undefined;
  const parsedRemaining = hasRemaining ? parsePercent(root.remainingPercentage, "remainingPercentage") : undefined;

  let resetsAt: number | undefined;
  if (root.resetTime !== undefined) {
    if (typeof root.resetTime !== "string") {
      throw new Error("Google AI Ultra usage response resetTime must be a string.");
    }
    const trimmed = root.resetTime.trim();
    if (trimmed) {
      const parsedMs = Date.parse(trimmed);
      if (!Number.isFinite(parsedMs)) {
        throw new Error("Google AI Ultra usage response resetTime was not a valid timestamp.");
      }
      resetsAt = Math.floor(parsedMs / 1_000);
    }
  }

  const metrics: UsageMetric[] = [];
  if (root.modelUsages !== undefined) {
    if (!Array.isArray(root.modelUsages)) {
      throw new Error("Google AI Ultra usage response modelUsages must be an array.");
    }
    for (const rawItem of root.modelUsages) {
      const item = asObject(rawItem);
      if (!item) throw new Error("Google AI Ultra model usage entry must be an object.");
      if (typeof item.modelId !== "string") continue;
      const modelId = sanitizeDisplayText(item.modelId);
      if (!modelId) continue;
      const used = item.usedPercentage === undefined ? 0 : parsePercent(item.usedPercentage, "usedPercentage");
      metrics.push({
        id: `model-usage:${modelId}`,
        label: modelId,
        value: roundPercent(used),
        unit: "percent",
      });
    }
  }

  if (parsedRemaining === undefined && resetsAt === undefined && metrics.length === 0) {
    throw new Error("Google AI Ultra usage response did not contain quota data.");
  }

  const remaining = roundPercent(parsedRemaining ?? 0);
  const used = roundPercent(100 - remaining);
  const quotaBucket: UsageBucket = {
    id: "quota",
    label: "Quota",
    used,
    remaining,
    limit: 100,
    unit: "percent",
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  };

  return {
    providerId: "google-ai-ultra",
    providerName: "Google AI Ultra",
    capturedAt,
    source: "google-ai-ultra-quota",
    semantics: {
      kind: "consumer-subscription",
      label: "Google AI Ultra subscription quota",
    },
    buckets: [quotaBucket],
    metrics,
  };
}

function parsePercent(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error(`Google AI Ultra usage response ${field} must be a percentage between 0 and 100.`);
  }
  return value;
}

function roundPercent(value: number): number {
  const clamped = Math.min(100, Math.max(0, value));
  return Math.round(clamped * 100) / 100;
}
