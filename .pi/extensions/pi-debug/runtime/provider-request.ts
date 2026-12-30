import { sanitizeDiagnosticText } from "./text.js";

const PLAN_MODE_MARKER = "[CODEX-LIKE PLAN MODE ACTIVE]";
const MAX_TOOL_NAMES = 200;
const MAX_TOOL_NAME_LENGTH = 128;

export type ResponseTelemetryState = "pending" | "received" | "unavailable" | "unsupported";

export interface ProviderRequestDiagnostic {
  version: 3;
  requestIndex: number;
  capturedAt: number;
  sessionId: string;
  provider: string | null;
  model: string | null;
  planModeMarkerPresent: boolean;
  requestBytes: number | null;
  toolDefinitionBytes: number | null;
  topLevelToolNames: string[];
  topLevelToolNamesComplete?: boolean;
  transcriptToolNames: string[];
  responseTelemetry: ResponseTelemetryState;
  response: ProviderResponseDiagnostic | null;
}

export type ProviderResponseDiagnostic = {
  requestIndex: number;
  capturedAt: number;
  status: number;
} & ({ version: 1; responseHeaderLatencyMs: number } | { version: 2; responseHeaderLatencyMs: null });

export interface ProviderRequestIdentity {
  requestIndex: number;
  capturedAt: number;
  sessionId: string;
  provider?: string;
  model?: string;
}

export function extractProviderRequestDiagnostic(
  payload: unknown,
  identity: ProviderRequestIdentity,
): ProviderRequestDiagnostic {
  const root = asRecord(payload);
  const config = asRecord(root?.config);
  const context = asRecord(root?.context);
  return {
    version: 3,
    requestIndex: identity.requestIndex,
    capturedAt: identity.capturedAt,
    sessionId: sanitizeDiagnosticText(identity.sessionId, 128),
    provider: identity.provider ? sanitizeDiagnosticText(identity.provider, 128) : null,
    model: identity.model ? sanitizeDiagnosticText(identity.model, 256) : null,
    planModeMarkerPresent:
      containsMarker(root?.instructions) ||
      containsMarker(config?.systemInstruction) ||
      containsMarker(context?.systemPrompt) ||
      containsMarker(root?.system),
    requestBytes: jsonByteLength(payload),
    toolDefinitionBytes: providerToolDefinitionByteLength(root),
    ...extractProviderToolNames(root),
    transcriptToolNames: extractTranscriptToolNames(root?.input, root?.messages),
    responseTelemetry: "pending",
    response: null,
  };
}

export function createProviderResponseDiagnostic(
  request: ProviderRequestDiagnostic,
  status: number,
  capturedAt: number,
  measureHeaderLatency = true,
): ProviderResponseDiagnostic {
  const identity = {
    requestIndex: request.requestIndex,
    capturedAt,
    status: Number.isInteger(status) ? status : 0,
  };
  return measureHeaderLatency
    ? { ...identity, version: 1, responseHeaderLatencyMs: Math.max(0, capturedAt - request.capturedAt) }
    : { ...identity, version: 2, responseHeaderLatencyMs: null };
}

export function restoreProviderRequestDiagnostic(value: unknown): ProviderRequestDiagnostic | undefined {
  const record = asRecord(value);
  if (!isProviderRequestBase(record)) return undefined;
  const rawNames = record.topLevelToolNames as string[];
  const topLevelToolNames = normalizeNames(rawNames);
  if (record.version === 1 || record.version === 2) {
    const response = record.version === 2 && isProviderResponseDiagnostic(record.response) ? record.response : null;
    return {
      version: 3,
      requestIndex: record.requestIndex as number,
      capturedAt: record.capturedAt as number,
      sessionId: sanitizeDiagnosticText(record.sessionId as string, 128),
      provider: typeof record.provider === "string" ? sanitizeDiagnosticText(record.provider, 128) : null,
      model: typeof record.model === "string" ? sanitizeDiagnosticText(record.model, 256) : null,
      planModeMarkerPresent: record.planModeMarkerPresent as boolean,
      requestBytes: record.version === 2 && isNullableFiniteNumber(record.requestBytes) ? record.requestBytes : null,
      toolDefinitionBytes:
        record.version === 2 && isNullableFiniteNumber(record.toolDefinitionBytes) ? record.toolDefinitionBytes : null,
      topLevelToolNames,
      transcriptToolNames: normalizeNames(record.transcriptToolNames as string[]),
      responseTelemetry: response ? "received" : "unavailable",
      response,
    };
  }
  if (
    record.version !== 3 ||
    !isNullableFiniteNumber(record.requestBytes) ||
    !isNullableFiniteNumber(record.toolDefinitionBytes) ||
    !isResponseTelemetryState(record.responseTelemetry) ||
    !(record.response === null || isProviderResponseDiagnostic(record.response)) ||
    (record.responseTelemetry === "received") !== isProviderResponseDiagnostic(record.response)
  ) {
    return undefined;
  }
  return {
    version: 3,
    requestIndex: record.requestIndex as number,
    capturedAt: record.capturedAt as number,
    sessionId: sanitizeDiagnosticText(record.sessionId as string, 128),
    provider: typeof record.provider === "string" ? sanitizeDiagnosticText(record.provider, 128) : null,
    model: typeof record.model === "string" ? sanitizeDiagnosticText(record.model, 256) : null,
    planModeMarkerPresent: record.planModeMarkerPresent as boolean,
    requestBytes: record.requestBytes,
    toolDefinitionBytes: record.toolDefinitionBytes,
    topLevelToolNames,
    topLevelToolNamesComplete:
      record.topLevelToolNamesComplete === true &&
      rawNames.length === topLevelToolNames.length &&
      rawNames.every((name, index) => name === topLevelToolNames[index]),
    transcriptToolNames: normalizeNames(record.transcriptToolNames as string[]),
    responseTelemetry: record.responseTelemetry === "pending" ? "unavailable" : record.responseTelemetry,
    response: record.response as ProviderResponseDiagnostic | null,
  };
}

export function isProviderResponseDiagnostic(value: unknown): value is ProviderResponseDiagnostic {
  const record = asRecord(value);
  return (
    record !== undefined &&
    isNonNegativeInteger(record.requestIndex) &&
    isFiniteNumber(record.capturedAt) &&
    isNonNegativeInteger(record.status) &&
    ((record.version === 1 && isFiniteNumber(record.responseHeaderLatencyMs) && record.responseHeaderLatencyMs >= 0) ||
      (record.version === 2 && record.responseHeaderLatencyMs === null))
  );
}

export function attachProviderResponse(request: ProviderRequestDiagnostic, response: ProviderResponseDiagnostic): void {
  if (request.requestIndex !== response.requestIndex) return;
  request.responseTelemetry = "received";
  request.response = response;
}

function isProviderRequestBase(record: Record<string, unknown> | undefined): record is Record<string, unknown> {
  return (
    (record?.version === 1 || record?.version === 2 || record?.version === 3) &&
    isNonNegativeInteger(record.requestIndex) &&
    isFiniteNumber(record.capturedAt) &&
    typeof record.sessionId === "string" &&
    (record.provider === null || typeof record.provider === "string") &&
    (record.model === null || typeof record.model === "string") &&
    typeof record.planModeMarkerPresent === "boolean" &&
    isStringArray(record.topLevelToolNames) &&
    isStringArray(record.transcriptToolNames)
  );
}

function extractProviderToolDefinitionContainers(root: Record<string, unknown> | undefined): unknown[] {
  const config = asRecord(root?.config);
  const toolConfig = asRecord(root?.toolConfig);
  const context = asRecord(root?.context);
  const containers = [root?.tools, config?.tools, toolConfig?.tools, context?.tools].filter(
    (value) => value !== undefined,
  );
  if (!Array.isArray(root?.messages)) return containers;
  for (const message of root.messages) {
    const tools = asRecord(message)?.tools;
    if (tools !== undefined) containers.push(tools);
  }
  return containers;
}

function providerToolDefinitionByteLength(root: Record<string, unknown> | undefined): number | null {
  const containers = extractProviderToolDefinitionContainers(root);
  let total = 0;
  for (const container of containers) {
    const bytes = jsonByteLength(container);
    if (bytes === null) return null;
    total += bytes;
  }
  return total;
}

function extractProviderToolNames(root: Record<string, unknown> | undefined) {
  const names: string[] = [];
  let observed = false;
  let complete = true;
  function collect(container: unknown, format: "standard" | "google" | "bedrock" = "standard") {
    if (container === undefined) return;
    observed = true;
    if (!Array.isArray(container)) {
      complete = false;
      return;
    }
    for (const item of container) {
      const record = asRecord(item);
      if (format === "google") {
        if (!Array.isArray(record?.functionDeclarations)) complete = false;
        else collect(record.functionDeclarations);
        continue;
      }
      const raw = format === "bedrock" ? asRecord(record?.toolSpec)?.name : toolName(record);
      const name = normalizeName(raw);
      if (!name || name !== raw || record?.tools !== undefined) complete = false;
      if (name) names.push(name);
    }
  }
  collect(root?.tools);
  collect(asRecord(root?.config)?.tools, "google");
  collect(asRecord(root?.toolConfig)?.tools, "bedrock");
  collect(asRecord(root?.context)?.tools);
  return {
    topLevelToolNames: normalizeNames(names),
    topLevelToolNamesComplete: observed && complete && names.length <= MAX_TOOL_NAMES,
  };
}

function toolName(record: Record<string, unknown> | undefined) {
  return [record?.name, asRecord(record?.function)?.name, asRecord(record?.custom)?.name].find(
    (value) => typeof value === "string" && value.trim(),
  );
}

function extractTranscriptToolNames(input: unknown, messages: unknown): string[] {
  const names: string[] = [];
  if (Array.isArray(input)) {
    for (const item of input) {
      const record = asRecord(item);
      if (record?.type !== "additional_tools" && record?.type !== "tool_search_output") {
        continue;
      }
      names.push(...extractToolNames(record.tools));
      if (record.type === "tool_search_output") {
        const output = asRecord(record.output);
        names.push(...extractToolNames(Array.isArray(record.output) ? record.output : output?.tools));
      }
    }
  }
  if (Array.isArray(messages)) {
    for (const message of messages) {
      names.push(...extractToolNames(asRecord(message)?.tools));
    }
  }
  return normalizeNames(names);
}

function extractToolNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const candidate of value) {
    const record = asRecord(candidate);
    if (!record) continue;
    const name = normalizeName(toolName(record));
    if (name) names.push(name);
  }
  return normalizeNames(names);
}

function containsMarker(value: unknown): boolean {
  if (typeof value === "string") return value.includes(PLAN_MODE_MARKER);
  if (Array.isArray(value)) return value.some(containsMarker);
  const record = asRecord(value);
  if (!record) return false;
  return containsMarker(record.text) || containsMarker(record.content);
}

function normalizeName(value: unknown) {
  return typeof value === "string" ? sanitizeDiagnosticText(value, MAX_TOOL_NAME_LENGTH) : undefined;
}

function normalizeNames(names: readonly string[]): string[] {
  return [...new Set(names.map((name) => sanitizeDiagnosticText(name, MAX_TOOL_NAME_LENGTH)))]
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right))
    .slice(0, MAX_TOOL_NAMES);
}

function jsonByteLength(value: unknown): number | null {
  if (value === undefined) return 0;
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    return null;
  }
}

function isResponseTelemetryState(value: unknown): value is ResponseTelemetryState {
  return value === "pending" || value === "received" || value === "unavailable" || value === "unsupported";
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
