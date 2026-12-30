import { sanitizeDiagnosticText } from "./text.js";

const PLAN_MODE_MARKER = "[CODEX-LIKE PLAN MODE ACTIVE]";
const MAX_TOOL_NAMES = 200;
const MAX_TOOL_NAME_LENGTH = 128;

export type ResponseTelemetryState = "pending" | "received" | "unavailable" | "unsupported";

export interface ProviderRequestDiagnostic {
  version: 3;
  id?: string;
  requestIndex: number;
  capturedAt: number;
  sessionId: string;
  provider: string | null;
  model: string | null;
  planModeMarkerPresent: boolean;
  requestBytes: number | null;
  // Unmarked records can contain renamed tools and omit transcript definitions from byte counts.
  toolMetadataVersion?: 1;
  toolDefinitionBytes: number | null;
  topLevelToolNames: string[];
  topLevelToolNamesComplete?: boolean;
  transcriptToolNames: string[];
  transcriptToolNamesComplete?: boolean;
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
  const bedrock = asRecord(root?.toolConfig)?.tools;
  const top = toolList();
  top.collect(root?.tools);
  top.collect(config?.tools, "google");
  top.collect(bedrock, "bedrock");
  top.collect(context?.tools);
  const transcript = toolList();
  const { containers, definitions } = transcriptDefinitions(root);
  for (const container of containers) transcript.collect(container);
  if (definitions.length) transcript.collect(definitions);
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
    toolMetadataVersion: 1,
    toolDefinitionBytes: providerToolDefinitionByteLength([
      root?.tools,
      config?.tools,
      bedrock,
      context?.tools,
      ...containers,
      ...definitions,
    ]),
    topLevelToolNames: top.names(),
    topLevelToolNamesComplete: top.complete() ?? false,
    transcriptToolNames: transcript.names(),
    transcriptToolNamesComplete: transcript.complete(),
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
  const topLevelToolNames = normalizeNames(rawNames.filter(isExactName));
  const rawTranscript = record.transcriptToolNames as string[];
  const transcriptToolNames = normalizeNames(rawTranscript.filter(isExactName));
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
      transcriptToolNames,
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
  const current = record.toolMetadataVersion === 1;
  return {
    version: 3,
    requestIndex: record.requestIndex as number,
    capturedAt: record.capturedAt as number,
    sessionId: sanitizeDiagnosticText(record.sessionId as string, 128),
    provider: typeof record.provider === "string" ? sanitizeDiagnosticText(record.provider, 128) : null,
    model: typeof record.model === "string" ? sanitizeDiagnosticText(record.model, 256) : null,
    planModeMarkerPresent: record.planModeMarkerPresent as boolean,
    requestBytes: record.requestBytes,
    toolMetadataVersion: current ? 1 : undefined,
    toolDefinitionBytes: record.toolDefinitionBytes,
    topLevelToolNames,
    topLevelToolNamesComplete:
      current && record.topLevelToolNamesComplete === true && unchanged(rawNames, topLevelToolNames),
    transcriptToolNames,
    transcriptToolNamesComplete:
      !rawTranscript.length && record.transcriptToolNamesComplete === undefined
        ? undefined
        : current && record.transcriptToolNamesComplete === true && unchanged(rawTranscript, transcriptToolNames),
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

function providerToolDefinitionByteLength(containers: unknown[]): number | null {
  let total = 0;
  for (const container of containers) {
    const bytes = jsonByteLength(container);
    if (bytes === null) return null;
    total += bytes;
  }
  return total;
}

function toolList() {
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
      if (record?.tools !== undefined) complete = false;
      if (isExactName(raw)) names.push(raw);
      else complete = false;
    }
  }
  return {
    collect,
    names: () => normalizeNames(names),
    complete: () => (observed ? complete && names.length <= MAX_TOOL_NAMES : undefined),
  };
}

function toolName(record: Record<string, unknown> | undefined) {
  return [record?.name, asRecord(record?.function)?.name, asRecord(record?.custom)?.name].find(
    (value) => typeof value === "string" && value.trim(),
  );
}

function transcriptDefinitions(root: Record<string, unknown> | undefined) {
  const containers: unknown[] = [];
  const definitions: unknown[] = [];
  if (Array.isArray(root?.input)) {
    for (const item of root.input) {
      const record = asRecord(item);
      if (record?.type !== "additional_tools" && record?.type !== "tool_search_output") continue;
      if (record.tools !== undefined) containers.push(record.tools);
      if (record.type === "tool_search_output") {
        const tools = Array.isArray(record.output) ? record.output : asRecord(record.output)?.tools;
        if (tools !== undefined) containers.push(tools);
      }
    }
  }
  if (Array.isArray(root?.messages)) {
    for (const message of root.messages) {
      const record = asRecord(message);
      if (record?.tools !== undefined) containers.push(record.tools);
      if (record?.role !== "system" || !Array.isArray(record.content)) continue;
      for (const block of record.content) {
        const addition = asRecord(block);
        if (addition?.type === "tool_addition") definitions.push(asRecord(addition.tool)?.definition);
      }
    }
  }
  const messages = asRecord(root?.context)?.messages;
  if (Array.isArray(messages)) {
    for (const message of messages) {
      const record = asRecord(message);
      if (record?.role === "system" && record.toolsAdded !== undefined) containers.push(record.toolsAdded);
    }
  }
  return { containers, definitions };
}

function containsMarker(value: unknown): boolean {
  if (typeof value === "string") return value.includes(PLAN_MODE_MARKER);
  if (Array.isArray(value)) return value.some(containsMarker);
  const record = asRecord(value);
  if (!record) return false;
  return containsMarker(record.text) || containsMarker(record.content);
}

function isExactName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_TOOL_NAME_LENGTH &&
    sanitizeDiagnosticText(value, MAX_TOOL_NAME_LENGTH) === value
  );
}

function unchanged(raw: readonly string[], names: readonly string[]) {
  return raw.length === names.length && raw.every((name, index) => name === names[index]);
}

function normalizeNames(names: readonly string[]): string[] {
  return [...new Set(names)].sort((left, right) => left.localeCompare(right)).slice(0, MAX_TOOL_NAMES);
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
