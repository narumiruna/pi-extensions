import { parseOptions as parseCommandOptions } from "./commands/command.js";
import type { CommandOptions } from "./commands/command-types.js";

export const parseOptions: (args: string[]) => CommandOptions = parseCommandOptions;

export { completeSyncArguments, splitArgs } from "./commands/command.js";
export { encodeKey, posixJoin, safeJoin, safeName } from "./engine/paths.js";
export { isConfiguredSnapshotPath } from "./engine/policy/directory.js";
export { canonicalSnapshotPathForConfig } from "./engine/policy/include.js";
export {
  isEnabled,
  isExplicitlyEnabled,
  loadConfig,
  sessionTokenWarnings,
} from "./engine/settings/config.js";
export { isCloudflareR2Endpoint } from "./engine/settings/settings-validation.js";
export {
  collectFiles,
  filterSnapshotForConfigPolicy,
  isDeniedPath,
  isSessionPath,
  mergeRemotePreservedFiles,
  mergeRemoteSessionFiles,
  scanSnapshot,
  sessionSnapshotPathFromAbsolute,
  snapshotWithoutSessions,
} from "./engine/snapshot/snapshot.js";
export {
  addTopLevelCaseVariantDeletes,
  appliedFileHashMap,
  preflightSnapshotApply,
  protectSnapshotApplyPlan,
} from "./engine/snapshot/snapshot-apply.js";
export {
  canPullRemoteSessionsOnFirstSync,
  canPullRemoteSettingsOnFirstSync,
  hasRemoteChanges,
  sessionHashMap,
  settingsHashesMatchState,
  settingsHashMap,
  settingsHashMapFromState,
} from "./engine/sync/sync-state.js";
export { default, type SyncDependencies } from "./sync-extension.js";
