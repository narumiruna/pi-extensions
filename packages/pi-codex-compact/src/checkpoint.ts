import { createHash, randomUUID } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api } from "@earendil-works/pi-ai";
import type { CompactionEntry, SessionEntry } from "@earendil-works/pi-coding-agent";
import { validateContextManagementHistory } from "./context-management.js";
import type { RemoteCompactionProtocol, ResponsesCompactionProfile } from "./model-api.js";
import { type JsonObject, validateCompactionItem } from "./protocol.js";

export const CHECKPOINT_KIND = "pi-codex-remote-compaction";
export const CHECKPOINT_VERSION = 3;
export const REPLACEMENT_TOKEN_BUDGET = 64_000;
export const REPLACEMENT_BYTE_BUDGET = 8 * 1024 * 1024;
const MAX_MEDIA_ITEM_BYTES = 2 * 1024 * 1024;
const MAX_CHECKPOINT_DETAILS_BYTES = 10 * 1024 * 1024;
const MAX_CHECKPOINT_ID_LENGTH = 128;
const MAX_PROVIDER_ID_LENGTH = 256;
const MAX_API_ID_LENGTH = 256;
const MAX_MODEL_ID_LENGTH = 512;
const MAX_KEPT_FINGERPRINTS = 100_000;

export type AsyncDecision =
  | "ready"
  | "waited"
  | "foreground_tree"
  | "foreground_image"
  | "foreground_budget"
  | "foreground_pairing"
  | "foreground_invalid"
  | "foreground_failed"
  | "foreground_no_job";

export interface CodexCheckpointDetails {
  asyncDecision?: AsyncDecision;
  kind: typeof CHECKPOINT_KIND;
  version: typeof CHECKPOINT_VERSION | 4;
  compactedThroughEntryId?: string;
  checkpointId: string;
  provider: string;
  api: Api;
  profile: ResponsesCompactionProfile;
  modelId: string;
  protocol: RemoteCompactionProtocol;
  replacementHistory: JsonObject[];
  keptMessageFingerprints: string[];
  createdAt: string;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, stableValue(child)]),
  );
}

function serializedBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

export function fingerprintMessage(message: AgentMessage): string {
  return createHash("sha256")
    .update(JSON.stringify(stableValue(message)))
    .digest("hex");
}

export function checkpointMarker(checkpointId: string): string {
  return [
    `[PI_CODEX_REMOTE_CHECKPOINT:${checkpointId}]`,
    "Opaque checkpoint injection failed. Do not infer missing history; tell the user to re-enable",
    "@narumitw/pi-codex-compact with its issuing provider and a compatible Responses API and profile.",
  ].join(" ");
}

export function fallbackSummary(checkpointId: string): string {
  return [
    `Responses compaction checkpoint ${checkpointId} stores the older history opaquely.`,
    "Full replay requires @narumitw/pi-codex-compact and its issuing provider with a compatible Responses API and profile.",
    "Without them, only Pi's retained recent messages remain available.",
  ].join(" ");
}

function markerMessage(checkpointId: string, timestamp: number): AgentMessage {
  return {
    role: "user",
    content: [{ type: "text", text: checkpointMarker(checkpointId) }],
    timestamp,
  };
}

export function parseCheckpointDetails(value: unknown): CodexCheckpointDetails | undefined {
  if (!isObject(value)) return undefined;
  try {
    if (serializedBytes(value) > MAX_CHECKPOINT_DETAILS_BYTES) return undefined;
  } catch {
    return undefined;
  }
  const isVersionOne =
    value.version === 1 && value.api === "openai-codex-responses" && value.protocol === "remote-compaction-v2";
  const isVersionTwo =
    value.version === 2 &&
    (value.api === "openai-codex-responses" ||
      value.api === "openai-responses" ||
      value.api === "azure-openai-responses") &&
    (value.protocol === "remote-v2" || value.protocol === "responses-compact");
  const { compactedThroughEntryId } = value;
  const isVersionFour =
    value.version === 4 &&
    value.protocol === "remote-v2" &&
    typeof compactedThroughEntryId === "string" &&
    compactedThroughEntryId.length <= MAX_CHECKPOINT_ID_LENGTH &&
    /^\S+$/.test(compactedThroughEntryId);
  const hasExplicitProfile =
    (value.version === CHECKPOINT_VERSION || isVersionFour) &&
    typeof value.api === "string" &&
    value.api.length > 0 &&
    value.api.length <= MAX_API_ID_LENGTH &&
    (value.profile === "codex-responses-v1" || value.profile === "openai-responses-v1") &&
    (value.protocol === "remote-v2" ||
      value.protocol === "responses-compact" ||
      value.protocol === "context-management");
  if (
    value.kind !== CHECKPOINT_KIND ||
    (!isVersionOne && !isVersionTwo && !hasExplicitProfile) ||
    typeof value.checkpointId !== "string" ||
    value.checkpointId.length < 8 ||
    value.checkpointId.length > MAX_CHECKPOINT_ID_LENGTH ||
    typeof value.provider !== "string" ||
    value.provider.length === 0 ||
    value.provider.length > MAX_PROVIDER_ID_LENGTH ||
    typeof value.modelId !== "string" ||
    value.modelId.length === 0 ||
    value.modelId.length > MAX_MODEL_ID_LENGTH ||
    !Array.isArray(value.replacementHistory) ||
    !Array.isArray(value.keptMessageFingerprints) ||
    value.keptMessageFingerprints.length > MAX_KEPT_FINGERPRINTS ||
    typeof value.createdAt !== "string" ||
    value.createdAt.length > 64
  ) {
    return undefined;
  }
  const api = value.api as Api;
  const profile =
    api === "openai-codex-responses"
      ? "codex-responses-v1"
      : api === "openai-responses" || api === "azure-openai-responses"
        ? "openai-responses-v1"
        : value.profile;
  if (
    (profile !== "codex-responses-v1" && profile !== "openai-responses-v1") ||
    (api !== "openai-codex-responses" &&
      api !== "openai-responses" &&
      api !== "azure-openai-responses" &&
      profile !== "codex-responses-v1") ||
    (hasExplicitProfile && value.profile !== profile)
  ) {
    return undefined;
  }
  if (
    value.replacementHistory.length === 0 ||
    !value.replacementHistory.every(isObject) ||
    !value.keptMessageFingerprints.every(
      (fingerprint) => typeof fingerprint === "string" && /^[a-f0-9]{64}$/.test(fingerprint),
    ) ||
    serializedBytes(value.replacementHistory) > REPLACEMENT_BYTE_BUDGET
  ) {
    return undefined;
  }
  try {
    if (value.protocol === "context-management") {
      validateContextManagementHistory(value.replacementHistory, { byteBudget: REPLACEMENT_BYTE_BUDGET });
    } else {
      validateCompactionItem(value.replacementHistory.at(-1));
    }
  } catch {
    return undefined;
  }
  return {
    kind: CHECKPOINT_KIND,
    version: isVersionFour ? 4 : CHECKPOINT_VERSION,
    ...(isVersionFour ? { compactedThroughEntryId } : {}),
    checkpointId: value.checkpointId,
    provider: value.provider,
    api,
    profile,
    modelId: value.modelId,
    protocol: isVersionOne ? "remote-v2" : (value.protocol as RemoteCompactionProtocol),
    replacementHistory: structuredClone(value.replacementHistory),
    keptMessageFingerprints: [...value.keptMessageFingerprints],
    createdAt: value.createdAt,
  };
}

function newestCompaction(entries: readonly SessionEntry[]): CompactionEntry | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry.type === "compaction") return entry;
  }
  return undefined;
}

export function hasActiveCheckpointClaim(entries: readonly SessionEntry[]): boolean {
  const entry = newestCompaction(entries);
  return !!entry && isObject(entry.details) && entry.details.kind === CHECKPOINT_KIND;
}

export function latestCheckpoint(entries: readonly SessionEntry[]):
  | {
      entry: CompactionEntry<CodexCheckpointDetails>;
      details: CodexCheckpointDetails;
    }
  | undefined {
  const entry = newestCompaction(entries);
  if (!entry) return undefined;
  const details = parseCheckpointDetails(entry.details);
  return details ? { entry: entry as CompactionEntry<CodexCheckpointDetails>, details } : undefined;
}

function isOlderCompactionSummary(message: AgentMessage, timestamp: number): boolean {
  return (
    message.role === "compactionSummary" &&
    Number.isFinite(message.timestamp) &&
    Number.isFinite(timestamp) &&
    message.timestamp < timestamp
  );
}

export function projectCheckpointContext(
  messages: readonly AgentMessage[],
  details: CodexCheckpointDetails,
  checkpointSummary: string,
): AgentMessage[] | undefined {
  const summaryIndex = messages.findIndex(
    (message) => message.role === "compactionSummary" && message.summary === checkpointSummary,
  );
  if (summaryIndex < 0) return undefined;
  const timestamp = messages[summaryIndex].timestamp;
  let messageIndex = summaryIndex + 1;
  let fingerprintIndex = 0;
  while (fingerprintIndex < details.keptMessageFingerprints.length) {
    if (messageIndex >= messages.length) return undefined;
    const message = messages[messageIndex];
    if (fingerprintMessage(message) === details.keptMessageFingerprints[fingerprintIndex]) {
      messageIndex += 1;
      fingerprintIndex += 1;
      continue;
    }
    if (details.version === CHECKPOINT_VERSION && isOlderCompactionSummary(message, timestamp)) {
      messageIndex += 1;
      continue;
    }
    return undefined;
  }
  while (
    details.version === CHECKPOINT_VERSION &&
    messageIndex < messages.length &&
    isOlderCompactionSummary(messages[messageIndex], timestamp)
  ) {
    messageIndex += 1;
  }
  return [
    ...messages.slice(0, summaryIndex),
    markerMessage(details.checkpointId, timestamp),
    ...messages.slice(messageIndex),
  ];
}

function rawText(item: JsonObject): string {
  if (!Array.isArray(item.content)) return "";
  return item.content
    .flatMap((part) =>
      isObject(part) && typeof part.text === "string" && part.type === "input_text" ? [part.text] : [],
    )
    .join("\n");
}

function hasMedia(item: JsonObject): boolean {
  return Array.isArray(item.content) && item.content.some((part) => isObject(part) && part.type === "input_image");
}

function truncateTextItem(item: JsonObject, maxChars: number): JsonObject | undefined {
  if (!Array.isArray(item.content) || maxChars <= 32) return undefined;
  let remaining = maxChars - 16;
  const content = [...item.content].reverse().flatMap((part) => {
    if (!isObject(part) || part.type !== "input_text" || typeof part.text !== "string" || remaining <= 0) {
      return [];
    }
    const text = part.text.slice(-remaining);
    remaining -= text.length;
    return [{ ...part, text: `[truncated]\n${text}` }];
  });
  if (content.length === 0) return undefined;
  return { ...item, content: content.reverse() };
}

export function buildReplacementHistory(
  input: readonly unknown[],
  compactionItem: JsonObject,
  options: { tokenBudget?: number; byteBudget?: number } = {},
): JsonObject[] {
  const tokenBudget = options.tokenBudget ?? REPLACEMENT_TOKEN_BUDGET;
  const byteBudget = options.byteBudget ?? REPLACEMENT_BYTE_BUDGET;
  const opaque = validateCompactionItem(compactionItem);
  let remainingBytes = byteBudget - serializedBytes(opaque);
  let remainingChars = tokenBudget * 4;
  if (remainingBytes <= 0) throw new Error("Opaque compaction item exceeds replacement history budget");
  const retainedNewestFirst: JsonObject[] = [];
  const candidates = input.filter(
    (item): item is JsonObject => isObject(item) && item.role === "user" && item.type !== "compaction_trigger",
  );
  for (let index = candidates.length - 1; index >= 0; index--) {
    const candidate = candidates[index];
    const bytes = serializedBytes(candidate);
    if (hasMedia(candidate) && bytes > MAX_MEDIA_ITEM_BYTES) continue;
    const text = rawText(candidate);
    let retained = candidate;
    if (text.length > remainingChars) {
      if (hasMedia(candidate)) continue;
      const truncated = truncateTextItem(candidate, remainingChars);
      if (!truncated) continue;
      retained = truncated;
    }
    if (serializedBytes(retained) > remainingBytes) {
      if (hasMedia(retained)) continue;
      const maxCharsByBytes = Math.max(0, remainingBytes - 128);
      const truncated = truncateTextItem(retained, Math.min(remainingChars, maxCharsByBytes));
      if (!truncated || serializedBytes(truncated) > remainingBytes) continue;
      retained = truncated;
    }
    retainedNewestFirst.push(structuredClone(retained));
    remainingBytes -= serializedBytes(retained);
    remainingChars -= Math.min(remainingChars, rawText(retained).length);
    if (remainingBytes <= 128 || remainingChars <= 32) break;
  }
  return [...retainedNewestFirst.reverse(), opaque];
}

export function createCheckpointDetails(input: {
  asyncDecision?: AsyncDecision;
  provider: string;
  api: Api;
  profile: ResponsesCompactionProfile;
  modelId: string;
  protocol: RemoteCompactionProtocol;
  replacementHistory: JsonObject[];
  keptMessages: readonly AgentMessage[];
  compactedThroughEntryId?: string;
  checkpointId?: string;
  createdAt?: string;
}): CodexCheckpointDetails {
  const details: CodexCheckpointDetails = {
    kind: CHECKPOINT_KIND,
    version: input.compactedThroughEntryId === undefined ? CHECKPOINT_VERSION : 4,
    compactedThroughEntryId: input.compactedThroughEntryId,
    checkpointId: input.checkpointId ?? randomUUID(),
    provider: input.provider,
    api: input.api,
    profile: input.profile,
    modelId: input.modelId,
    protocol: input.protocol,
    replacementHistory: structuredClone(input.replacementHistory),
    keptMessageFingerprints: input.keptMessages.map(fingerprintMessage),
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
  const parsed = parseCheckpointDetails(details);
  if (!parsed) throw new Error("Created an invalid Codex checkpoint");
  if (input.asyncDecision) {
    const annotated = { ...parsed, asyncDecision: input.asyncDecision };
    if (serializedBytes(annotated) <= MAX_CHECKPOINT_DETAILS_BYTES) return annotated;
  }
  return parsed;
}
