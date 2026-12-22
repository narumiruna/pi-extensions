import { isDeepStrictEqual } from "node:util";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  buildContextEntries,
  buildSessionProjection,
  type ProjectedSessionEntry,
  type SessionEntry,
  sessionEntryToContextMessages,
} from "@earendil-works/pi-coding-agent";
import { fingerprintMessage, type latestCheckpoint, projectCheckpointContext } from "./checkpoint.js";

type Checkpoint = NonNullable<ReturnType<typeof latestCheckpoint>>;

// A newly appended compaction suppresses all retained compaction entries and
// folds pre-compaction system messages into its own system checkpoint.
function retainedMessages({ sourceEntry, messages }: ProjectedSessionEntry): AgentMessage[] {
  return sourceEntry.type === "compaction" ? [] : messages.filter((message) => message.role !== "system");
}

/** Use the same finalized projection as Pi, including edits and suppressed older summaries. */
export function projectedKeptMessages(
  entries: SessionEntry[],
  leafId: string | null,
  firstKeptEntryId: string,
): AgentMessage[] {
  const projection = buildSessionProjection(entries, leafId);
  const index = projection.entries.findIndex(({ sourceEntry }) => sourceEntry.id === firstKeptEntryId);
  if (index < 0) throw new Error("Pi compaction cut point is not present in the active context");
  return projection.entries.slice(index).flatMap(retainedMessages);
}

interface CheckpointCut {
  firstKeptEntryId: string;
  keptMessages: AgentMessage[];
  compactedThroughEntryId?: string;
}

function branchPositions(entries: SessionEntry[]): Map<string, number> | undefined {
  const positions = new Map<string, number>();
  for (const [index, entry] of entries.entries()) {
    if (!entry.id || positions.has(entry.id) || entry.parentId !== (entries[index - 1]?.id ?? null)) return undefined;
    positions.set(entry.id, index);
  }
  return positions;
}

function checkpointCut(
  entries: SessionEntry[],
  firstKeptEntryId: string,
  through: number,
  positions: Map<string, number>,
): CheckpointCut | undefined {
  for (let i = through + 1; i < entries.length; i++) {
    const entry = entries[i];
    if (
      entry.type === "compaction" ||
      entry.type === "context_edit" ||
      (entry.type === "message" && entry.message.role === "system")
    )
      return undefined;
  }
  const projected = buildSessionProjection(entries).entries;
  const cut = projected.findIndex(({ sourceEntry }) => sourceEntry.id === firstKeptEntryId);
  if (cut < 0 || projected[cut].sourceEntry.type === "compaction") return undefined;
  const suffix = projected.findIndex(
    ({ sourceEntry, messages }) => messages.length > 0 && (positions.get(sourceEntry.id) ?? -1) > through,
  );
  if (suffix < 0) return { firstKeptEntryId, keptMessages: projected.slice(cut).flatMap(retainedMessages) };
  return {
    firstKeptEntryId: projected[Math.min(cut, suffix)].sourceEntry.id,
    keptMessages: projected.slice(cut, suffix).flatMap(retainedMessages),
    compactedThroughEntryId: entries[through].id,
  };
}

export function asyncCheckpointCut(
  entries: SessionEntry[],
  firstKeptEntryId: string,
  snapshotLeafId: string,
): CheckpointCut | undefined {
  const positions = branchPositions(entries);
  const through = positions?.get(snapshotLeafId);
  if (!positions || through === undefined) return undefined;
  return checkpointCut(entries, firstKeptEntryId, through, positions);
}

function projectAsyncCheckpoint(
  messages: readonly AgentMessage[],
  entries: SessionEntry[],
  { entry, details }: Checkpoint,
): AgentMessage[] | undefined {
  const positions = branchPositions(entries);
  const index = positions?.get(entry.id);
  const throughId = details.compactedThroughEntryId;
  if (!positions || index === undefined || !throughId) return undefined;
  const through = positions.get(throughId);
  if (through === undefined || through >= index) return undefined;
  if (!isDeepStrictEqual(entries[index], entry)) return undefined;
  const cut = checkpointCut(entries.slice(0, index), entry.firstKeptEntryId, through, positions);
  if (!cut?.compactedThroughEntryId || cut.firstKeptEntryId !== entry.firstKeptEntryId) return undefined;
  const expected = details.keptMessageFingerprints;
  if (
    cut.keptMessages.length !== expected.length ||
    cut.keptMessages.some((message, i) => fingerprintMessage(message) !== expected[i])
  )
    return undefined;

  for (let i = index + 1; i < entries.length; i++) {
    const later = entries[i];
    if (later.type === "context_edit" && (positions.get(later.targetId) ?? -1) <= through) return undefined;
  }
  const current = buildSessionProjection(entries).entries;
  if (current[0]?.sourceEntry.id !== entry.id) return undefined;
  const end = current.findIndex(({ sourceEntry }) => sourceEntry.id === entry.parentId);
  const summary = messages.findIndex(
    (message) => message.role === "compactionSummary" && message.summary === entry.summary,
  );
  if (end < 1 || summary < 0) return undefined;
  const retained = current.slice(1, end + 1).flatMap(({ messages }) => messages);
  for (const [i, saved] of retained.entries()) {
    const visible = messages[summary + 1 + i];
    if (
      i >= expected.length &&
      saved.role === "toolResult" &&
      visible?.role === "toolResult" &&
      saved.toolCallId === visible.toolCallId &&
      saved.toolName === visible.toolName &&
      saved.timestamp === visible.timestamp
    )
      continue;
    if (!isDeepStrictEqual(visible, saved)) return undefined;
  }
  return projectCheckpointContext(messages, details, entry.summary);
}

export function projectSessionCheckpointContext(
  messages: readonly AgentMessage[],
  entries: SessionEntry[],
  checkpoint: Checkpoint,
): AgentMessage[] | undefined {
  const { entry, details } = checkpoint;
  if (details.version === 4) return projectAsyncCheckpoint(messages, entries, checkpoint);
  // Reconstruct only the snapshot that the provider actually compacted. Later edits
  // must still fail the ordinary prefix check rather than be silently absorbed.
  if (entry.parentId !== null && !entries.some((candidate) => candidate.id === entry.parentId)) return undefined;
  let canonical: AgentMessage[];
  try {
    canonical =
      entry.firstKeptEntryId === entry.id ? [] : projectedKeptMessages(entries, entry.parentId, entry.firstKeptEntryId);
  } catch {
    return undefined;
  }
  const fingerprints = canonical.map(fingerprintMessage);
  const matches = (expected: readonly string[]) =>
    expected.length === details.keptMessageFingerprints.length &&
    expected.every((fingerprint, index) => fingerprint === details.keptMessageFingerprints[index]);
  if (!matches(fingerprints)) {
    // Older releases fingerprinted raw entries, including omitted messages and
    // nested summaries. Accept that contract only after verifying the entire raw
    // snapshot; never relax the fingerprint check against arbitrary current text.
    const raw = buildContextEntries(entries, entry.parentId);
    const index = raw.findIndex((candidate) => candidate.id === entry.firstKeptEntryId);
    if (index < 0 || !matches(raw.slice(index).flatMap(sessionEntryToContextMessages).map(fingerprintMessage)))
      return undefined;
  }
  return projectCheckpointContext(messages, { ...details, keptMessageFingerprints: fingerprints }, entry.summary);
}
