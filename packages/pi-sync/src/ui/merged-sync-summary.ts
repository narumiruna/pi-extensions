import { truncateToWidth } from "@earendil-works/pi-tui";
import type { PublicationCapability } from "../engine/backends/sync-backend.js";
import type { MergeReview } from "../engine/host.js";
import type { Snapshot } from "../engine/snapshot/snapshot-types.js";
import type { FileMergeDecision } from "../engine/sync/file-merge-planner.js";
import { transferChanges as changes, type TransferChange as FileChange } from "../engine/sync/transfer-changes.js";
import { safeTerminalText, snapshotPathLabel } from "../engine/text.js";

export interface MergedSyncSummaryInput {
  setupName: string;
  destination: string;
  localBefore: Snapshot;
  localAfter: Snapshot;
  remoteBefore: Snapshot;
  remoteAfter: Snapshot;
  publish: boolean;
  sessions: boolean;
  groups: readonly { paths: readonly string[] }[];
  decisions: readonly FileMergeDecision[];
  capability: PublicationCapability;
}

export function mergedSyncSummary(input: MergedSyncSummaryInput) {
  return formatMergeReview({
    setupName: input.setupName,
    destination: input.destination,
    local: changes(input.localBefore, input.localAfter),
    remote: changes(input.remoteBefore, input.remoteAfter),
    publish: input.publish,
    sessions: input.sessions,
    groups: input.groups,
    sources: new Map(
      input.decisions.filter((item) => item.kind === "accepted").map((item) => [item.path, item.source]),
    ),
    capability: input.capability,
  });
}

export function formatMergeReview(input: MergeReview) {
  const { local, remote, sources } = input;
  const all = [...local, ...remote];
  const updatesOnly = all.length > 0 && all.every((change) => change.action === "Update");
  const verb = updatesOnly ? "Update" : "Apply changes to";
  const title =
    local.length && remote.length
      ? "Apply local and remote changes?"
      : all.length
        ? `${verb} ${all.length} ${local.length ? "local" : "remote"} ${all.length === 1 ? "file" : "files"}?`
        : input.publish
          ? "Publish a new remote snapshot?"
          : "Pi Sync is already up to date.";
  const confirmationLabel =
    local.length && remote.length
      ? "apply local and remote changes"
      : all.length
        ? `${updatesOnly ? "update" : "apply changes to"} ${local.length ? "local" : "remote"} ${all.length === 1 ? "file" : "files"}`
        : "publish remote snapshot";
  const label = (change: FileChange, side: "local" | "remote") => {
    const source = sources.get(change.path);
    const suffix =
      source === "merged"
        ? " (merged content)"
        : side === "local" && source === "remote"
          ? change.action === "Delete"
            ? " (deleted remotely)"
            : " from remote"
          : "";
    return `${change.action} ${snapshotPathLabel(change.path)}${suffix}`;
  };
  const section = (items: FileChange[], side: "local" | "remote", compact: boolean) => {
    const heading = side === "local" ? "Local changes" : "Remote file changes";
    if (!items.length) return [`${heading}: none`];
    const counts = ["Add", "Update", "Delete"].flatMap((action) => {
      const count = items.filter((item) => item.action === action).length;
      return count ? [`${count} ${action.toLowerCase()}`] : [];
    });
    return [
      `${heading}: ${counts.join(", ")}`,
      ...(compact ? items.slice(0, 3) : items).map(
        (item) => `  ${compact ? truncateToWidth(label(item, side), 80) : label(item, side)}`,
      ),
      ...(compact && items.length > 3 ? [`  ${items.length - 3} more files — View details`] : []),
    ];
  };
  const context = [`Setup: ${safeTerminalText(input.setupName)}`, `Remote: ${safeTerminalText(input.destination)}`];
  const safety = [
    `Remote snapshot publication: ${input.publish ? "yes" : "no"}`,
    "Remote removals affect the active snapshot; retained history is not erased.",
    `Sessions: ${input.sessions ? "included — may contain private conversations" : "not included"}`,
    input.groups.length
      ? `Unresolved groups: ${input.groups.length} — these paths stay unchanged on each side`
      : "Conflicts: none",
    ...(input.publish && input.capability === "read-check-write-verify"
      ? ["Warning: simultaneous remote writes can still race; visible changes are rejected."]
      : []),
    ...(input.publish && input.capability === "conditional-required"
      ? ["Remote publication requires verified conditional writes; verification failure stops the transfer."]
      : []),
    "The current session is protected. A backup and recovery journal will be saved.",
    "Resources will not reload automatically.",
  ];
  return {
    title,
    confirmationLabel,
    lines: [
      ...context.map((line) => truncateToWidth(line, 100)),
      ...section(local, "local", true),
      ...section(remote, "remote", true),
      ...safety,
    ],
    content: [
      ...context,
      "",
      ...section(local, "local", false),
      "",
      ...section(remote, "remote", false),
      "",
      ...safety,
      ...input.groups.flatMap((group) =>
        group.paths.map((filePath) => `Unchanged (unresolved): ${snapshotPathLabel(filePath)}`),
      ),
    ].join("\n"),
  };
}
