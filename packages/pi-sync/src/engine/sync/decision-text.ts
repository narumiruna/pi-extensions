import type { DifferenceSummary } from "../host.js";
import type { RemoteSelectionState } from "../policy/selection.js";
import { diffCounts, diffRow, safeTerminalText, snapshotPathLabel } from "../text.js";
import type { SyncDecision } from "./sync-decision.js";

interface SelectionMismatch {
  setupName: string;
  local: readonly string[];
  remote: readonly string[];
  localOnly: readonly string[];
  remoteOnly: readonly string[];
  localExclude: readonly string[];
  remoteExclude: readonly string[];
  sameExclusions: boolean;
  directory?: {
    localScope?: string;
    remoteScope?: string;
    localReinclude: readonly string[];
    remoteReinclude: readonly string[];
  };
}

export function formatDifference(summary: DifferenceSummary) {
  if ("paths" in summary)
    return [
      `Remote is empty. Local push would upload: ${safeTerminalText(summary.localId)}`,
      ...summary.paths.map((path) => `Add: ${snapshotPathLabel(path)}`),
    ].join("\n");
  return [
    ...diffCounts(summary.localCount, summary.remoteId, summary.remoteCount),
    "",
    ...(summary.rows.length ? summary.rows.map(diffRow) : ["No file differences."]),
  ].join("\n");
}

export function formatDecisionReview(
  decision: Omit<SyncDecision, "configIdentity" | "directions" | "directMessage" | "review">,
  comparison: DifferenceSummary,
) {
  const { kind, causes, previousInclude = [], currentInclude } = decision;
  const { policyChanged } = causes;
  const causeLines =
    kind === "first-sync-settings-diverged"
      ? ["This machine and the remote have different Pi settings on first sync."]
      : kind === "first-sync-sessions-diverged"
        ? ["Pi settings match, but local and remote sessions differ on first sync."]
        : kind === "remote-empty"
          ? ["The remote storage location is empty."]
          : [
              ...(causes.localChanged ? ["Local content changed since the last sync."] : []),
              ...(causes.remoteChanged ? ["Remote content changed since the last sync."] : []),
              ...(causes.policyChanged ? ["Included content changed since the last sync."] : []),
            ];
  return [
    `Sync setup: ${safeTerminalText(decision.setupName)}`,
    "",
    "Why a decision is required:",
    ...causeLines,
    ...(policyChanged
      ? [
          "",
          `Previously included: ${selectionLabel(decision.previousScope, previousInclude)}`,
          `Currently included: ${selectionLabel(decision.currentScope, currentInclude)}`,
          `Previously excluded: ${safeList(decision.previousExclude ?? [])}`,
          `Currently excluded: ${safeList(decision.currentExclude ?? [])}`,
          ...(decision.previousScope || decision.currentScope
            ? [
                `Previously re-included: ${safeList(decision.previousReinclude ?? [])}`,
                `Currently re-included: ${safeList(decision.currentReinclude ?? [])}`,
              ]
            : []),
        ]
      : []),
    "",
    "Observed differences:",
    ...formatDifference(comparison).split("\n").map(safeTerminalText),
  ].join("\n");
}

function selectionLabel(scope: "agent-directory" | undefined, include: readonly string[]) {
  return scope === "agent-directory"
    ? `eligible files in the Pi agent directory (sessions ${include.includes("sessions") ? "opted in" : "off"})`
    : safeList(include);
}

function safeList(values: readonly string[]) {
  return values.length > 0 ? values.map(safeTerminalText).join(", ") : "none";
}

export function formatSelection(state: RemoteSelectionState | undefined) {
  if (!state) return "remote included content: unavailable (remote is empty)";
  if (state.kind === "same") return "remote included content: matches this setup";
  if (state.kind === "legacy") {
    return `remote included content: unavailable in legacy snapshot (${state.discovered.length} path${state.discovered.length === 1 ? "" : "s"} discovered, partial)`;
  }
  return [
    "remote included content: differs from this setup",
    `remote-only selection: ${safeList(state.remoteOnly)}`,
    `local-only selection: ${safeList(state.localOnly)}`,
    `remote excluded paths: ${safeList(state.exclude ?? [])}`,
    ...(state.scope
      ? [`remote scope: ${state.scope}`, `remote re-included paths: ${safeList(state.reinclude ?? [])}`]
      : []),
  ].join("\n");
}

export function formatSelectionMismatch(comparison: SelectionMismatch) {
  const { setupName, local: localInclude, remote: remoteInclude, localExclude, remoteExclude, directory } = comparison;
  const lines = [
    `Synced content differs for sync setup “${stripTerminalControls(setupName)}”.`,
    `Remote-only: ${comparison.remoteOnly.join(", ") || "none"}`,
    `This-device-only: ${comparison.localOnly.join(", ") || "none"}`,
  ];
  if (directory) {
    lines.push(
      `Remote scope: ${directory.remoteScope ?? "selected paths or legacy"}`,
      `This device scope: ${directory.localScope ?? "selected paths"}`,
      `Remote excluded paths: ${remoteExclude.join(", ") || "none"}`,
      `This device excluded paths: ${localExclude.join(", ") || "none"}`,
      `Remote re-included paths: ${directory.remoteReinclude.join(", ") || "none"}`,
      `This device re-included paths: ${directory.localReinclude.join(", ") || "none"}`,
    );
  } else if (!comparison.sameExclusions) {
    lines.push(
      `Remote excluded paths: ${remoteExclude.join(", ") || "none"}`,
      `This device excluded paths: ${localExclude.join(", ") || "none"}`,
    );
  } else if (comparison.remoteOnly.length === 0 && comparison.localOnly.length === 0) {
    lines.push(
      "Only ordering differs.",
      `Remote order: ${remoteInclude.join(", ") || "none"}`,
      `This device order: ${localInclude.join(", ") || "none"}`,
    );
  }
  lines.push("Run /sync in TUI to review both content lists and choose what happens next.");
  return lines.join("\n");
}

function stripTerminalControls(value: string) {
  return value.replace(/[\p{Cc}]/gu, "?");
}
