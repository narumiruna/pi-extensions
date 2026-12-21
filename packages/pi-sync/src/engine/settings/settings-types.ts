import type { ResolvedS3Backend, ResolvedSyncBackend } from "../backends/backend-types.js";
import type { RetiredSyncPreferences } from "../compatibility/retired-settings.js";
export type StorageConnectionType = "s3" | "git" | "webdav";
export type OnSwitchAction = "ask-before-pull" | "pull-after-switch" | "switch-only";
export type StartupAction = "off" | "check" | "pull" | "sync";
export type ShutdownAction = "off" | "push" | "sync";

export interface S3CredentialsSettings {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  [key: string]: unknown;
}

export interface WebDavCredentialsSettings {
  username: string;
  password: string;
  [key: string]: unknown;
}

export interface S3StorageConnectionSettings {
  type: "s3";
  endpoint: string;
  region: string;
  credentials: S3CredentialsSettings;
  remote?: never;
  url?: never;
  [key: string]: unknown;
}

export interface GitStorageConnectionSettings {
  type: "git";
  remote: string;
  endpoint?: never;
  region?: never;
  credentials?: never;
  url?: never;
  [key: string]: unknown;
}

export interface WebDavStorageConnectionSettings {
  type: "webdav";
  url: string;
  credentials: WebDavCredentialsSettings;
  endpoint?: never;
  region?: never;
  remote?: never;
  [key: string]: unknown;
}

export type StorageConnectionSettings =
  S3StorageConnectionSettings | GitStorageConnectionSettings | WebDavStorageConnectionSettings;

export interface CommonSyncSetupStorageSettings {
  connection: string;
  path: string;
  [key: string]: unknown;
}

export interface S3SyncSetupStorageSettings extends CommonSyncSetupStorageSettings {
  bucket: string;
  branch?: never;
}

export interface GitSyncSetupStorageSettings extends CommonSyncSetupStorageSettings {
  branch: string;
  bucket?: never;
}

export interface WebDavSyncSetupStorageSettings extends CommonSyncSetupStorageSettings {
  bucket?: never;
  branch?: never;
}

export type SyncSetupStorageSettings =
  S3SyncSetupStorageSettings | GitSyncSetupStorageSettings | WebDavSyncSetupStorageSettings;

export interface LifecycleSettings {
  onStartup?: StartupAction;
  onShutdown?: ShutdownAction;
  automatic?: boolean;
  automaticTransfer?: boolean;
}

interface CommonSyncPolicySettings extends LifecycleSettings, RetiredSyncPreferences {
  exclude?: string[];
  localFields?: string[];
  mergeSettings?: boolean;
  mergeContent?: boolean;
  partialSync?: boolean;
  maxFileSizeMiB?: number;
  maxDirectorySizeMiB?: number;
  [key: string]: unknown;
}

export type SyncPolicySettings = CommonSyncPolicySettings &
  (
    | { scope?: never; include: string[]; reinclude?: never; sessions?: never }
    | { scope: "agent-directory"; include?: never; reinclude?: string[]; sessions?: boolean }
  );

export interface SyncSetupSettings {
  storage: SyncSetupStorageSettings;
  sync: SyncPolicySettings;
  [key: string]: unknown;
}

export interface PiSyncSettingsV3 {
  version: 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
  activeSyncSetup?: string;
  onSwitch: OnSwitchAction;
  skipSecretScan?: boolean;
  showStatus?: boolean;
  debug?: boolean;
  storageConnections: Record<string, StorageConnectionSettings>;
  syncSetups: Record<string, SyncSetupSettings>;
  [key: string]: unknown;
}

export interface SyncConfig<Backend extends ResolvedSyncBackend = ResolvedS3Backend>
  extends LifecycleSettings,
    RetiredSyncPreferences {
  setupName: string;
  connectionName: string;
  storagePath: string;
  snapshotIdentity: string;
  include: string[];
  scope?: "agent-directory";
  exclude?: string[];
  reinclude?: string[];
  localFields?: string[];
  mergeSettings?: boolean;
  mergeContent?: boolean;
  partialSync?: boolean;
  maxFileSizeMiB?: number;
  maxDirectorySizeMiB?: number;
  onSwitch: OnSwitchAction;
  skipSecretScan: boolean;
  showStatus: boolean;
  debug?: boolean;
  backend: Backend;
}

export type AnySyncConfig = SyncConfig<ResolvedSyncBackend>;
export type CommonSyncConfig = Omit<AnySyncConfig, "backend">;

export interface PartialConfig extends LifecycleSettings, RetiredSyncPreferences {
  setupName: string;
  connectionName: string;
  storageKind: StorageConnectionType;
  storagePath: string;
  include: string[];
  scope?: "agent-directory";
  exclude?: string[];
  reinclude?: string[];
  onSwitch: OnSwitchAction;
  showStatus: boolean;
  bucket?: string;
  branch?: string;
}
