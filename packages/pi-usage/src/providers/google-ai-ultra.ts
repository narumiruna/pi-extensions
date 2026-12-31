import { createHash } from "node:crypto";
import { asObject } from "../as-object.js";
import { sanitizeDisplayText } from "../core.js";
import type { OAuthCredentialCandidates } from "../oauth-credential-source.js";
import type { PiModel, ResolvedUsageAuth, UsageBucket, UsageMetric, UsageReport } from "../types.js";

type RequestAuth = NonNullable<ResolvedUsageAuth["auth"]>;

function googleBearer(auth: RequestAuth): string | undefined {
  let authorization: string | null | undefined;
  for (const [name, value] of Object.entries(auth.headers ?? {})) {
    const key = name.toLowerCase();
    if (key === "x-goog-api-key" && value !== null) return undefined;
    if (key !== "authorization") continue;
    if (authorization !== undefined) return undefined;
    authorization = value;
  }
  if (authorization === undefined) return auth.apiKey;
  const access = /^Bearer +([^\s,]+)$/iu.exec(authorization ?? "")?.[1];
  return auth.apiKey === undefined || auth.apiKey === access ? access : undefined;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function googleGrantRevision(offered: Extract<OAuthCredentialCandidates, { ok: true }>, accessHash: string): string {
  const now = Date.now();
  const matches = offered.candidates.flatMap(({ access, refresh, expires }, index) =>
    digest(access) === accessHash ? [[index, refresh, expires > now]] : [],
  );
  return digest(JSON.stringify([offered.offeredCount, matches]));
}

export function googleGrantIsCurrent(
  grant: NonNullable<ResolvedUsageAuth["googleGrant"]>,
  offered: OAuthCredentialCandidates,
): boolean {
  return offered.ok && googleGrantRevision(offered, grant.accessHash) === grant.revision;
}

export function resolveGoogleAIUltraUsageAuth(
  auth: RequestAuth,
  providerAuth: RequestAuth,
  model: PiModel,
  offered: OAuthCredentialCandidates,
): ResolvedUsageAuth {
  const access = googleBearer(providerAuth);
  if (!access || googleBearer(auth) !== access) {
    throw new Error("Google AI Ultra usage requires matching provider and model OAuth Bearer authentication.");
  }
  if (!offered.ok) throw new Error("Google AI Ultra OAuth credential discovery failed closed.");
  const matches = new Set<string>();
  for (const candidate of offered.candidates) {
    if (candidate.access !== access) continue;
    if (
      candidate.type !== "oauth" ||
      !candidate.refresh ||
      !Number.isFinite(candidate.expires) ||
      candidate.expires <= Date.now()
    ) {
      throw new Error("The matching Google AI Ultra OAuth credential is incomplete or expired.");
    }
    matches.add(candidate.refresh);
  }
  const refresh = matches.values().next().value;
  if (!refresh || matches.size !== 1) {
    throw new Error("Google AI Ultra usage requires one matching OAuth grant. Reconnect with /login google-ai-ultra.");
  }
  const authorization = `Bearer ${access}`;
  const accessHash = digest(access);
  return {
    apiKey: access,
    headers: { Authorization: authorization },
    fingerprint: "",
    googleGrant: { accessHash, revision: googleGrantRevision(offered, accessHash) },
    secrets: [access, refresh, authorization],
    model,
  };
}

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
    const date =
      /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.exec(
        root.resetTime,
      )?.[1];
    const parsedMs = Date.parse(root.resetTime);
    if (
      !date ||
      date.startsWith("0000") ||
      !Number.isFinite(parsedMs) ||
      new Date(date).toISOString().slice(0, 10) !== date
    ) {
      throw new Error("Google AI Ultra usage response resetTime was not a valid timestamp.");
    }
    resetsAt = Math.floor(parsedMs / 1_000);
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
