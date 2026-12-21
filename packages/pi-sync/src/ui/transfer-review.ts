import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ChangeReview, ReviewRequest } from "../engine/host.js";
import { transferCounts } from "../engine/sync/transfer-changes.js";
import { safeTerminalText, snapshotPathLabel } from "../engine/text.js";
import { formatMergeReview } from "./merged-sync-summary.js";

interface ReviewDocument {
  title: string;
  content: string;
  lines?: readonly string[];
  confirmationLabel?: string;
}

function formatTransferReview(...sections: (string | { lines: string[]; content: string })[]) {
  return {
    lines: sections.flatMap((section) => (typeof section === "string" ? section.split("\n") : section.lines)),
    content: sections.map((section) => (typeof section === "string" ? section : section.content)).join("\n"),
  };
}

function changeLines(changes: ChangeReview["changes"], side: "locally" | "remotely") {
  const counts = transferCounts(changes);
  const heading = `Changes: ${counts.add} add · ${counts.update} update · ${counts.remove} remove`;
  const lines = changes.length ? [heading] : [heading, "No file changes."];
  return {
    lines,
    content: [
      ...lines,
      ...changes.map(
        ({ action, path }) => `${action === "Delete" ? "Remove" : action} ${side}: ${snapshotPathLabel(path)}`,
      ),
    ].join("\n"),
  };
}

function excludedPolicyLines(config: ChangeReview) {
  const scoped = config.scope === "agent-directory";
  return [
    ...(scoped
      ? [
          "Scope: eligible files in the Pi agent directory.",
          "Always local: Pi credentials (auth.json), project trust (trust.json), their lock files, and Pi Sync settings and service state.",
        ]
      : []),
    ...(config.exclude === undefined && !scoped
      ? []
      : [`Excluded paths: ${(config.exclude ?? []).map(safeTerminalText).join(", ") || "none"}`]),
    ...(scoped ? [`Re-included paths: ${(config.reinclude ?? []).map(safeTerminalText).join(", ") || "none"}`] : []),
    ...(scoped || config.exclude !== undefined
      ? [
          "Excluded local files remain untouched; matching paths are omitted from new publications, not erased from history.",
        ]
      : []),
  ];
}

function pushSummary(config: Extract<ReviewRequest, { kind: "push" }>) {
  return formatTransferReview(
    `Sync setup: ${safeTerminalText(config.setupName)}`,
    `Storage location: ${safeTerminalText(config.destination)}`,
    `Direction: Local → Remote. Source: ${safeTerminalText(config.source)}.`,
    `Publish a snapshot containing ${config.fileCount} files; unchanged and preserved files are not counted as changes.`,
    `Sessions: ${config.sessions ? "included — may contain private conversations" : "not included"}`,
    ...excludedPolicyLines(config),
    config.latest !== undefined ? `Remote latest: ${safeTerminalText(config.latest)}` : "Remote latest: empty",
    "Publication effect: the backend's active head will reference the new immutable snapshot. Removed paths leave the active snapshot; retained history is not erased.",
    ...(config.selectionChanged
      ? ["Included-content policy effect: replace the differing remote selection with this setup's local selection."]
      : []),
    changeLines(config.changes, "remotely"),
    config.skipSecretScan
      ? "Warning: possible-secret scanning is disabled for this push."
      : config.preserved > 0
        ? `Possible secrets in locally managed files were scanned before this prompt; ${config.preserved} preserved remote file(s) were not rescanned.`
        : "Possible secrets were scanned before this prompt.",
    ...(config.scope === "agent-directory"
      ? ["Warning: synced files may contain secrets or other sensitive data that the scanner cannot identify."]
      : []),
  );
}

function applySummary(request: Extract<ReviewRequest, { kind: "pull" | "rollback" }>) {
  const rollback = request.kind === "rollback";
  return formatTransferReview(
    `Sync setup: ${safeTerminalText(request.setupName)}`,
    `Storage location: ${safeTerminalText(request.destination)}`,
    rollback ? "Direction: Historical snapshot → Local and remote active head." : "Direction: Remote → Local.",
    `Snapshot: ${safeTerminalText(request.snapshot)}`,
    ...excludedPolicyLines(request),
    `Sessions: ${request.sessions ? "included — may contain private conversations" : "not included"}`,
    `Protected live sessions: ${request.protectedCount || "none"}`,
    changeLines(request.changes, "locally"),
    ...(request.caseCleanup ? ["Case-variant aliases are removed before writing canonical paths."] : []),
    rollback
      ? "A local backup is created before applying; the backend's active head will change."
      : "A local backup is created before these writes/deletes. The remote active snapshot is unchanged.",
  );
}

export function formatReview(request: ReviewRequest): ReviewDocument {
  switch (request.kind) {
    case "merge":
      return formatMergeReview(request);
    case "push":
      return {
        title:
          request.intent === "force"
            ? "Force push?"
            : request.intent === "refreshed"
              ? "Remote changed during review. Push the refreshed plan?"
              : request.includesSessions
                ? "Push pi settings and sessions?"
                : "Push pi settings?",
        ...pushSummary(request),
      };
    case "pull":
    case "rollback":
      return {
        title:
          request.kind === "rollback"
            ? request.includesSessions
              ? "Rollback pi settings and sessions?"
              : "Rollback pi settings?"
            : request.force
              ? "Force pull?"
              : request.includesSessions
                ? "Pull pi settings and sessions?"
                : "Pull pi settings?",
        ...applySummary(request),
      };
    case "reload":
      return {
        title: "Reload Pi resources now?",
        content: "This reloads extensions, skills, prompts, themes, and context files.",
      };
    case "field-migration":
      return {
        title: "Migrate portable settings policy?",
        content: `New machine-local fields: ${request.fields.map(safeTerminalText).join(", ") || "none"}. Additions remove fields from future snapshots, not old history. Removals make local-only values portable again and a pull may replace them. The selected direction is authoritative; inspect /sync diff first. This confirmation is required even with --yes.`,
      };
    case "conflict":
      return {
        title: "Review private conflict versions",
        content: request.content,
        confirmationLabel: "Continue to resolution choices",
      };
    case "history-repair":
      return {
        title: "Repair active WebDAV snapshot history?",
        content: [
          `Setup: ${safeTerminalText(request.setupName)}`,
          `Storage: ${safeTerminalText(request.destination)}`,
          `Active snapshot: ${safeTerminalText(request.snapshot)}`,
          "This runs a temporary conditional write/delete probe, then adds this snapshot to remote History if it is still missing. If History is full, the oldest entry is dropped. The active snapshot and local files do not change.",
        ].join("\n"),
      };
    case "document":
      return { ...request, lines: request.content.split("\n") };
  }
}

export async function reviewTransfer(
  ctx: ExtensionContext,
  request: ReviewRequest,
  signal: AbortSignal | undefined,
  isCurrent: () => boolean,
) {
  const { title, content, lines, confirmationLabel } = formatReview(request);
  const force = request.kind === "push" ? request.intent === "force" : request.kind === "pull" && request.force;
  const paged =
    (request.kind === "push" || request.kind === "pull") &&
    ctx.hasUI &&
    (ctx.mode === "tui" || (force && ctx.mode === "rpc"));
  if (confirmationLabel || paged) {
    const { confirmMergeReview } = await import("./merge-review.js");
    if (signal?.aborted || !isCurrent()) return false;
    return confirmMergeReview(
      ctx,
      title,
      content,
      signal,
      isCurrent,
      confirmationLabel ?? "apply reviewed transfer",
      lines,
    );
  }
  return ctx.ui.confirm(title, content, { signal });
}
