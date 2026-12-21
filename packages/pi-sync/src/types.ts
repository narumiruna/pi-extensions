// Compatibility type surface; implementation modules import from the owning domain.

export type { CommandArgumentCompletion, CommandOptions } from "./commands/command-types.js";
export type {
  LatestPointer,
  RemoteObject,
  ResolvedGitBackend,
  ResolvedGitDestination,
  ResolvedGitStorageProfile,
  ResolvedS3Backend,
  ResolvedS3Destination,
  ResolvedS3StorageProfile,
  ResolvedSyncBackend,
  ResolvedWebDavBackend,
  ResolvedWebDavDestination,
  ResolvedWebDavStorageProfile,
} from "./engine/backends/backend-types.js";
export type {
  AnySyncConfig,
  CommonSyncConfig,
  CommonSyncSetupStorageSettings,
  GitStorageConnectionSettings,
  GitSyncSetupStorageSettings,
  OnSwitchAction,
  PartialConfig,
  PiSyncSettingsV3,
  S3CredentialsSettings,
  S3StorageConnectionSettings,
  S3SyncSetupStorageSettings,
  StorageConnectionSettings,
  StorageConnectionType,
  SyncConfig,
  SyncPolicySettings,
  SyncSetupSettings,
  SyncSetupStorageSettings,
  WebDavCredentialsSettings,
  WebDavStorageConnectionSettings,
  WebDavSyncSetupStorageSettings,
} from "./engine/settings/settings-types.js";
export type {
  Snapshot,
  SnapshotApplyPlan,
  SnapshotFile,
  SnapshotOptions,
  SnapshotSelection,
} from "./engine/snapshot/snapshot-types.js";
export type { LockFile, SyncState } from "./engine/state/state-types.js";
