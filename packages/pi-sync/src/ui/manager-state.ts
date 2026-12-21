import { stripVTControlCharacters } from "node:util";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { sameSyncExclude } from "../engine/policy/exclude.js";
import { compareSyncInclude, syncSelectionHasContent } from "../engine/policy/include.js";
import { createSettingsConfigView, syncCheckConfigFingerprint } from "../engine/settings/config.js";
import { type LocalConfigDocument, readActiveLocalConfigDocumentForRepair } from "../engine/settings/config-file.js";
import type { AnySyncConfig } from "../engine/settings/settings-types.js";
import { isCloudflareR2Endpoint } from "../engine/settings/settings-validation.js";
import { describeLock } from "../engine/state/lock-policy.js";
import {
  inspectOperationAvailability,
  type OperationAvailability,
  operationBlocksChanges,
  operationCanRecover,
  transferRecoveryNotice,
} from "../engine/state/operation-availability.js";
import { readStateForConfig, syncStateFingerprint } from "../engine/state/sync-state-store.js";
import { errorMessage } from "../engine/sync/sync-errors.js";
import { safeTerminalText } from "../engine/text.js";
import type { StartupObservation } from "../sync/sync-inspection.js";
import { lifecycleSummary } from "./automatic-sync-summary.js";
import {
  observationMatchesConfig,
  observationSummary,
  type SyncAttentionState,
  syncAttentionMatchesConfig,
} from "./sync-attention.js";
import { hasAnotherSwitchableSetup } from "./sync-setups-ui.js";

export const MAIN_MENU_ACTIONS = [
  "Sync now",
  "Pull from remote",
  "Push to remote",
  "View differences",
  "Settings",
  "History",
] as const;

export interface ManagerDescription {
  title: string;
  actions: string[];
  configReview?: { setupName: string; fingerprint: string };
  operation?: OperationAvailability;
  attention?: SyncAttentionState;
  observation?: StartupObservation;
  publicationRecovery?: boolean;
  attentionBlocksSync?: boolean;
  attentionReviewDisabled?: boolean;
}

export async function describeManagerState(
  signal?: AbortSignal,
  attention?: SyncAttentionState,
  inspectOperation: () => Promise<OperationAvailability> = inspectOperationAvailability,
  observation?: StartupObservation,
): Promise<ManagerDescription> {
  signal?.throwIfAborted();
  let document: LocalConfigDocument | undefined;
  let view: ReturnType<typeof createSettingsConfigView> | undefined;
  try {
    document = await readActiveLocalConfigDocumentForRepair();
    signal?.throwIfAborted();
    if (document) view = createSettingsConfigView(document);
  } catch (error) {
    signal?.throwIfAborted();
    return {
      title: [
        "Manage sync",
        "",
        "Settings file needs repair. Automatic actions and settings writes are paused.",
        `Error: ${safeTerminalText(errorMessage(error))}`,
        ...(document ? [`File: ${safeTerminalText(document.path)}`] : []),
        "",
        "Resolve the settings error, then reopen /sync.",
      ].join("\n"),
      actions: [],
    };
  }
  if (!view || !document) {
    return {
      title: ["Manage sync", "", "Not set up.", "", "What do you want to do?"].join("\n"),
      actions: ["Set up sync"],
    };
  }
  if (view.setupNames.length === 0) {
    return {
      title: [
        "Manage sync",
        "",
        "No sync setups are configured.",
        "Add a sync setup using an existing storage connection.",
        "",
        "What do you want to do?",
      ].join("\n"),
      actions: ["Sync setups…", "Storage connections…"],
    };
  }
  try {
    signal?.throwIfAborted();
    const config = await view.observe(undefined, signal);
    signal?.throwIfAborted();
    const operation = await inspectOperation();
    signal?.throwIfAborted();
    const changesBlocked = operationBlocksChanges(operation);
    const recovery = transferRecoveryNotice(config, operation);
    const publicationRecovery = operation.kind === "free" && recovery?.kind === "publication";
    const operationLines = operationStatusLines(operation);
    if (recovery) operationLines.push(recovery.message);
    let currentAttention: SyncAttentionState | undefined;
    let alternateUsable = false;
    if (attention && !publicationRecovery) {
      try {
        const attentionConfig =
          attention.decision.setupName === config.setupName
            ? config
            : await view.observe(attention.decision.setupName, signal);
        alternateUsable = attentionConfig.setupName !== config.setupName;
        if (syncAttentionMatchesConfig(attention, attentionConfig)) currentAttention = attention;
      } catch {
        currentAttention = undefined;
      }
      signal?.throwIfAborted();
    }
    const attentionComparison = currentAttention
      ? compareSyncInclude(currentAttention.decision.localInclude, currentAttention.decision.remoteInclude)
      : undefined;
    const attentionExclusionsDiffer = currentAttention
      ? !sameSyncExclude(currentAttention.decision.localExclude, currentAttention.decision.remoteExclude)
      : false;
    const attentionDirectoryPolicy =
      currentAttention?.decision.localDirectory || currentAttention?.decision.remoteDirectory;
    const noSyncedContent = !syncSelectionHasContent(config);
    const syncState = changesBlocked ? undefined : await readStateForConfig(config).catch(() => undefined);
    signal?.throwIfAborted();
    const currentObservation =
      !publicationRecovery &&
      observation &&
      observationMatchesConfig(observation, config) &&
      syncState &&
      syncStateFingerprint(syncState) === observation.inspection.stateIdentity
        ? observation
        : undefined;
    const lastAppliedSnapshot = syncState?.lastAppliedSnapshot
      ? truncatePlainText(syncState.lastAppliedSnapshot, 40)
      : syncState
        ? "Never synced"
        : "Unavailable";
    const canSwitch = !changesBlocked && (alternateUsable || (await hasAnotherSwitchableSetup(view, signal)));
    signal?.throwIfAborted();
    const mainActions: string[] = [...MAIN_MENU_ACTIONS];
    if (canSwitch) mainActions.push("Switch sync setup");
    if (syncState?.unresolved?.length) mainActions.unshift("Review unresolved conflicts");
    const ordinaryTitle = [
      "Manage sync",
      `Current sync setup: ${safeTerminalText(config.setupName)}`,
      ...operationLines,
      `Storage: ${backendStorageDescription(config)}`,
      ...(config.scope ? ["Sync scope: Pi agent directory, with exclusions"] : []),
      ...(syncState?.unresolved?.length
        ? [`Unresolved: ${syncState.unresolved.length} dependency groups · review needed`]
        : []),
      ...(currentAttention
        ? [
            currentAttention.decision.setupName === config.setupName
              ? "Sync status: Review needed"
              : `Sync status: Review needed for setup ${safeTerminalText(currentAttention.decision.setupName)}`,
            attentionDirectoryPolicy
              ? "Sync scopes or directory rules differ."
              : attentionComparison?.remoteOnly.length === 0 && attentionComparison.localOnly.length === 0
                ? attentionExclusionsDiffer
                  ? "Synced-content exclusion rules differ."
                  : "Only the synced-content order differs."
                : `Remote-only paths: ${attentionComparison?.remoteOnly.length ?? 0} · Device-only paths: ${attentionComparison?.localOnly.length ?? 0}${attentionExclusionsDiffer ? " · Exclusion rules differ." : ""}`,
          ]
        : currentObservation
          ? [`Observed ${safeTerminalText(currentObservation.checkedAt)}: ${observationSummary(currentObservation)}`]
          : ["Remote status: Not checked"]),
      `Last applied snapshot: ${lastAppliedSnapshot}`,
      lifecycleSummary(config).join(" · "),
      ...(noSyncedContent && !publicationRecovery
        ? ["", "No included content is selected. Choose included content in Settings before syncing."]
        : []),
    ];
    return {
      title: (changesBlocked ? ["Manage sync", ...operationLines] : ordinaryTitle).join("\n"),
      publicationRecovery,
      actions: publicationRecovery
        ? ["Sync now", "View differences", "History"]
        : operationActions(operation, noSyncedContent, canSwitch, mainActions),
      configReview: { setupName: config.setupName, fingerprint: syncCheckConfigFingerprint(config) },
      operation,
      ...(currentObservation ? { observation: currentObservation } : {}),
      ...(currentAttention
        ? {
            attention: currentAttention,
            attentionBlocksSync: currentAttention.decision.setupName === config.setupName,
            attentionReviewDisabled: changesBlocked,
          }
        : {}),
    };
  } catch (error) {
    signal?.throwIfAborted();
    return {
      title: [
        "Manage sync",
        "",
        "Settings need attention. Automatic actions are paused.",
        `Current sync setup: ${safeTerminalText(view.activeSetupName ?? "none")}`,
        `Error: ${safeTerminalText(errorMessage(error))}`,
        `File: ${safeTerminalText(document.path)}`,
        "",
        "What do you want to do?",
      ].join("\n"),
      actions: ["Sync setups…", "Storage connections…", "History"],
    };
  }
}

function operationActions(
  operation: OperationAvailability,
  noSyncedContent: boolean,
  canSwitch: boolean,
  mainActions: string[],
) {
  if (operationCanRecover(operation)) {
    return ["Restore sync access… (recommended)", "History"];
  }
  if (operation.kind !== "free") {
    return ["Refresh operation status", "History"];
  }
  return noSyncedContent
    ? [
        ...(mainActions.includes("Review unresolved conflicts") ? ["Review unresolved conflicts"] : []),
        "Settings",
        ...(canSwitch ? ["Switch sync setup"] : []),
        "History",
      ]
    : mainActions;
}

function operationStatusLines(operation: OperationAvailability): string[] {
  switch (operation.kind) {
    case "free":
      return operation.abandoned
        ? [`Owner exited: ${describeLock(operation.abandoned)} The next transfer rechecks the lock.`]
        : [];
    case "live":
      return [`Running: ${describeLock(operation.lock)} Wait, then refresh.`];
    case "unverified":
      return [`Owner unverified: ${describeLock(operation.lock)} Check process access, then refresh.`];
    case "busy":
      return operation.lock
        ? [`Guard active: ${describeLock(operation.lock)} Wait, then refresh.`]
        : ["Pi-sync may be starting or finishing. Wait, then refresh."];
    case "recoverable-stale":
      return [
        `Sync paused: ${describeLock(operation.lock)} Check for pending remote writes before restoring. Transfer actions and Settings return after unlock.`,
      ];
    case "recoverable-unreadable":
      return ["Sync paused: owner unknown. Close other Pi sessions and verify no write is pending before restoring."];
    case "inspection-error":
      return ["Lock check failed. Fix path access, then refresh; Transfer actions and Settings remain unavailable."];
  }
}

function truncatePlainText(value: string, width: number) {
  const text = safeTerminalText(stripVTControlCharacters(value));
  return stripVTControlCharacters(truncateToWidth(text, width, "…"));
}

export function backendStorageDescription(config: AnySyncConfig) {
  const connection = safeTerminalText(config.connectionName);
  switch (config.backend.type) {
    case "s3": {
      const type =
        config.backend.profile.kind === "r2" || isCloudflareR2Endpoint(config.backend.profile.endpoint)
          ? "Cloudflare R2"
          : "S3-compatible";
      const { bucket, prefix } = config.backend.destination;
      return `${type} · ${connection} · ${safeTerminalText(bucket)} · ${safeTerminalText(prefix)}`;
    }
    case "webdav":
      return `WebDAV · ${connection} · ${safeTerminalText(config.backend.destination.path)}`;
    case "git": {
      const { branch, directory } = config.backend.destination;
      return `Git · ${connection} · ${safeTerminalText(branch)} · ${safeTerminalText(directory)}`;
    }
  }
}
