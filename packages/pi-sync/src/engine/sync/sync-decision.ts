import type { DifferenceSummary } from "../host.js";
import { includeFromSelectionConfig } from "../policy/include.js";
import { syncConfigReviewIdentity } from "../settings/config.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { snapshotDifferences } from "../snapshot/snapshot-difference.js";
import type { Snapshot } from "../snapshot/snapshot-types.js";
import type { SyncState } from "../state/state-types.js";
import { formatDecisionReview } from "./decision-text.js";
import { SyncDecisionRequiredError } from "./sync-errors.js";
import { syncPolicyChanged } from "./sync-state.js";

export type SyncDecisionKind =
  | "remote-or-policy-changed"
  | "both-changed"
  | "first-sync-settings-diverged"
  | "first-sync-sessions-diverged"
  | "remote-empty";

export type SyncResolutionDirection = "push" | "pull";

export interface SyncDecision {
  kind: SyncDecisionKind;
  setupName: string;
  configIdentity: string;
  causes: {
    localChanged: boolean;
    remoteChanged: boolean;
    policyChanged: boolean;
  };
  previousInclude?: readonly string[];
  currentInclude: readonly string[];
  previousExclude?: readonly string[];
  currentExclude?: readonly string[];
  previousScope?: "agent-directory";
  currentScope?: "agent-directory";
  previousReinclude?: readonly string[];
  currentReinclude?: readonly string[];
  review: string;
  directions: readonly SyncResolutionDirection[];
  directMessage: string;
}

export {
  isSyncDecisionRequiredError,
  SyncDecisionRequiredError,
} from "./sync-errors.js";

interface CreateSyncDecisionOptions {
  kind: SyncDecisionKind;
  config: AnySyncConfig;
  state: SyncState;
  local: Snapshot;
  remote?: Snapshot;
  localChanged: boolean;
  remoteChanged: boolean;
  directMessage: string;
}

export function createSyncDecision(options: CreateSyncDecisionOptions) {
  const { config, state, local, remote, kind } = options;
  const policyChanged = Boolean(state.lastAppliedSnapshot) && syncPolicyChanged(state, config);
  const previousInclude = includeFromSelectionConfig(state);
  const currentInclude = [...config.include];
  const causes = {
    localChanged: options.localChanged,
    remoteChanged: options.remoteChanged,
    policyChanged,
  };
  const details = {
    kind,
    setupName: config.setupName,
    causes,
    ...(policyChanged ? { previousInclude: [...previousInclude] } : {}),
    currentInclude,
    ...(policyChanged && state.exclude !== undefined ? { previousExclude: [...state.exclude] } : {}),
    ...(config.exclude === undefined ? {} : { currentExclude: [...config.exclude] }),
    ...(policyChanged && state.scope !== undefined ? { previousScope: state.scope } : {}),
    ...(config.scope === undefined ? {} : { currentScope: config.scope }),
    ...(policyChanged && state.reinclude !== undefined ? { previousReinclude: [...state.reinclude] } : {}),
    ...(config.reinclude === undefined ? {} : { currentReinclude: [...config.reinclude] }),
  };
  return new SyncDecisionRequiredError({
    ...details,
    configIdentity: syncConfigReviewIdentity(config),
    review: formatDecisionReview(details, differenceSummary(local, remote)),
    directions: kind === "remote-empty" ? ["push"] : ["push", "pull"],
    directMessage: options.directMessage,
  });
}

export function differenceSummary(local: Snapshot, remote?: Snapshot): DifferenceSummary {
  if (!remote) return { localId: local.id, paths: local.files.map((file) => file.path) };
  return {
    localCount: local.files.length,
    remoteCount: remote.files.length,
    remoteId: remote.id,
    rows: snapshotDifferences(local.files, remote.files).map(({ path, status }) => ({ path, status })),
  };
}
