import { normalizeEndpointIdentity } from "../backends/backend-identity.js";
import {
  normalizeGitBranch,
  normalizeGitDirectory,
  normalizeGitRemote,
  normalizeGitRemoteIdentity,
} from "../backends/git/git-config.js";
import {
  normalizeWebDavIdentityUrl,
  normalizeWebDavPath,
  normalizeWebDavUrl,
  validateWebDavCredentials,
} from "../backends/webdav/webdav-config.js";
import { validateRetiredSyncPreferences } from "../compatibility/retired-settings.js";
import { normalizeDirectoryRules } from "../policy/directory.js";
import { normalizeSyncExclude } from "../policy/exclude.js";
import { normalizeSyncInclude } from "../policy/include.js";
import { normalizeLocalFields } from "../policy/local-fields.js";
import { CONFIG_FILE_NAME } from "./config-file.js";
import { retiredIgnorePolicy } from "./retired-ignore-policy.js";
import type {
  OnSwitchAction,
  PiSyncSettingsV3,
  StorageConnectionSettings,
  SyncSetupSettings,
} from "./settings-types.js";

export const DEFAULT_ON_SWITCH: OnSwitchAction = "ask-before-pull";

export function normalizeOnSwitch(value: unknown): OnSwitchAction {
  if (value === "ask-before-pull" || value === "pull-after-switch" || value === "switch-only") {
    return value;
  }
  throw new Error(
    'Invalid pi-sync settings: onSwitch must be "ask-before-pull", "pull-after-switch", or "switch-only".',
  );
}

export function validateSettingsDocument(value: Record<string, unknown>): PiSyncSettingsV3 {
  const version = value.version;
  if (
    version !== 3 &&
    version !== 4 &&
    version !== 5 &&
    version !== 6 &&
    version !== 7 &&
    version !== 8 &&
    version !== 9 &&
    version !== 10
  ) {
    throw new Error(
      `Unsupported pi-sync settings: version 3 through 10 is required. Keep the existing ${CONFIG_FILE_NAME} for recovery and use a compatible Pi Sync client and daemon; do not downgrade settings. Pi Sync will not migrate or overwrite unsupported settings.`,
    );
  }
  rejectLegacyFields(
    value,
    [
      "profiles",
      "targets",
      "activeTarget",
      "targetSwitchAction",
      "endpoint",
      "bucket",
      "region",
      "accessKeyId",
      "secretAccessKey",
      "sessionToken",
      "profile",
      "prefix",
      "autoSync",
      "syncFiles",
      "syncSessions",
      "extraFiles",
    ],
    "top level",
  );
  normalizeOnSwitch(value.onSwitch);
  if (value.skipSecretScan !== undefined && typeof value.skipSecretScan !== "boolean") {
    throw new Error("Invalid pi-sync settings: skipSecretScan must be boolean.");
  }
  if (value.showStatus !== undefined && typeof value.showStatus !== "boolean") {
    throw new Error("Invalid pi-sync settings: showStatus must be boolean.");
  }
  if (value.debug !== undefined && typeof value.debug !== "boolean") {
    throw new Error("Invalid pi-sync settings: debug must be boolean.");
  }
  const storageConnections = requireNamedObjectMap(
    value.storageConnections,
    "storageConnections",
    "storage connection",
  );
  const syncSetups = requireNamedObjectMap(value.syncSetups, "syncSetups", "sync setup");
  for (const name of Object.keys(storageConnections)) {
    validateStorageConnection(
      name,
      requireOwnObject(storageConnections, name, "storage connection") as Record<string, unknown>,
    );
  }
  for (const name of Object.keys(syncSetups)) {
    validateSyncSetup(
      name,
      requireOwnObject(syncSetups, name, "sync setup") as Record<string, unknown>,
      storageConnections,
      version,
    );
  }
  const names = Object.keys(syncSetups);
  const activeSyncSetup = optionalCanonicalReference(value.activeSyncSetup, "activeSyncSetup");
  if (names.length === 0) {
    if (activeSyncSetup !== undefined) {
      throw new Error("Invalid pi-sync settings: empty syncSetups cannot have activeSyncSetup.");
    }
  } else if (!activeSyncSetup || !Object.hasOwn(syncSetups, activeSyncSetup)) {
    throw new Error("Invalid pi-sync settings: activeSyncSetup must reference an existing own-property sync setup.");
  }
  validateUniqueRemoteSyncSetups(syncSetups, storageConnections);
  return value as PiSyncSettingsV3;
}

function validateStorageConnection(name: string, value: Record<string, unknown>) {
  rejectLegacyFields(
    value,
    ["kind", "accessKeyId", "secretAccessKey", "sessionToken", "username", "password"],
    `storage connection “${name}”`,
  );
  const type = requiredString(value.type, `storage connection “${name}” type`);
  if (type !== "s3" && type !== "git" && type !== "webdav") {
    throw new Error(`Invalid pi-sync settings: storage connection “${name}” has unsupported type.`);
  }
  const known = ["endpoint", "region", "remote", "url", "credentials"];
  const allowed =
    type === "s3"
      ? new Set(["endpoint", "region", "credentials"])
      : type === "git"
        ? new Set(["remote"])
        : new Set(["url", "credentials"]);
  if (known.some((field) => Object.hasOwn(value, field) && !allowed.has(field))) {
    throw new Error(
      `Invalid pi-sync settings: ${type.toUpperCase()} storage connection “${name}” mixes backend fields.`,
    );
  }
  if (type === "git") {
    if (!normalizeGitRemote(requiredString(value.remote, `Git remote for “${name}”`))) {
      throw new Error(`Invalid pi-sync settings: Git remote for “${name}” is required.`);
    }
    return;
  }
  const credentials = requireRecord(value.credentials, `credentials for storage connection “${name}”`);
  if (type === "webdav") {
    normalizeWebDavUrl(requiredString(value.url, `WebDAV URL for “${name}”`));
    const username = requiredString(credentials.username, `WebDAV username for “${name}”`);
    const password = requiredSecret(credentials.password, `WebDAV password for “${name}”`);
    if (["accessKeyId", "secretAccessKey", "sessionToken"].some((field) => Object.hasOwn(credentials, field))) {
      throw new Error(`Invalid pi-sync settings: WebDAV credentials for “${name}” mix fields.`);
    }
    validateWebDavCredentials(username, password);
    return;
  }
  normalizeS3Endpoint(requiredString(value.endpoint, `S3 endpoint for “${name}”`));
  requiredString(value.region, `S3 region for “${name}”`);
  requiredString(credentials.accessKeyId, `S3 access key id for “${name}”`);
  requiredSecret(credentials.secretAccessKey, `S3 secret access key for “${name}”`);
  optionalString(credentials.sessionToken, `S3 session token for “${name}”`);
  if (["username", "password"].some((field) => Object.hasOwn(credentials, field))) {
    throw new Error(`Invalid pi-sync settings: S3 credentials for “${name}” mix fields.`);
  }
}

function validateSyncSetup(
  name: string,
  value: Record<string, unknown>,
  connections: Record<string, unknown>,
  version: PiSyncSettingsV3["version"],
) {
  rejectLegacyFields(
    value,
    [
      "profile",
      "bucket",
      "branch",
      "path",
      "prefix",
      "directory",
      "namespace",
      "autoSync",
      "syncFiles",
      "syncSessions",
      "extraFiles",
    ],
    `sync setup “${name}”`,
  );
  const storage = requireRecord(value.storage, `storage for sync setup “${name}”`);
  const sync = requireRecord(value.sync, `sync policy for sync setup “${name}”`);
  if (sync.pathPolicy === "ignore-file" || Object.hasOwn(sync, "ignoreFile")) throw retiredIgnorePolicy("settings");
  if (Object.hasOwn(sync, "pathPolicy")) throw new Error("Invalid pi-sync settings: unsupported sync.pathPolicy.");
  rejectLegacyFields(storage, ["profile", "prefix", "directory", "namespace"], `storage for sync setup “${name}”`);
  rejectLegacyFields(
    sync,
    ["autoSync", "syncFiles", "syncSessions", "extraFiles"],
    `sync policy for sync setup “${name}”`,
  );
  const connectionName = requiredCanonicalReference(
    storage.connection,
    `storage connection reference for sync setup “${name}”`,
  );
  validateConfigName(connectionName, "storage connection reference");
  const connection = ownObject<Record<string, unknown>>(connections, connectionName);
  if (!connection) {
    throw new Error(
      `Invalid pi-sync settings: sync setup “${name}” references missing storage connection “${connectionName}”.`,
    );
  }
  const type = connection.type;
  normalizeStoragePath(requiredString(storage.path, `storage path for sync setup “${name}”`));
  if (type === "s3") {
    normalizeS3Bucket(requiredString(storage.bucket, `S3 bucket for sync setup “${name}”`));
    if (Object.hasOwn(storage, "branch")) mixedSetupError("S3", name);
  } else if (type === "git") {
    normalizeGitBranch(requiredString(storage.branch, `Git branch for sync setup “${name}”`));
    if (Object.hasOwn(storage, "bucket")) mixedSetupError("Git", name);
  } else if (type === "webdav") {
    if (Object.hasOwn(storage, "bucket") || Object.hasOwn(storage, "branch")) {
      mixedSetupError("WebDAV", name);
    }
  }
  const localFields = normalizeLocalFields(sync.localFields);
  if (Object.hasOwn(sync, "scope")) {
    if (sync.scope !== "agent-directory") throw new Error("Invalid pi-sync settings: unsupported sync.scope.");
    if (version < 7) throw new Error("sync.scope requires explicit settings version 7.");
    if (Object.hasOwn(sync, "include"))
      throw new Error("Invalid pi-sync settings: agent-directory scope cannot use sync.include.");
    normalizeDirectoryRules(sync.exclude);
    normalizeDirectoryRules(sync.reinclude);
    if (sync.sessions !== undefined && typeof sync.sessions !== "boolean")
      throw new Error("Invalid pi-sync settings: sync.sessions must be boolean.");
  } else {
    if (Object.hasOwn(sync, "sessions") || Object.hasOwn(sync, "reinclude"))
      throw new Error("Invalid pi-sync settings: sync.sessions and sync.reinclude require agent-directory scope.");
    if (!Object.hasOwn(sync, "include"))
      throw new Error(`Invalid pi-sync settings: sync setup “${name}” is missing sync.include.`);
    const include = normalizeSyncInclude(sync.include);
    normalizeSyncExclude(sync.exclude);
    if (localFields.length > 0 && !include.includes("settings.json"))
      throw new Error("Nonempty localFields requires settings.json in sync.include.");
  }
  if (sync.localFields !== undefined && version < 4)
    throw new Error("localFields requires explicit settings version 4; older binaries must refuse portable state.");
  if (sync.exclude !== undefined && version < 6)
    throw new Error("sync.exclude requires explicit settings version 6; older clients must refuse excluded content.");
  if ((sync.mergeContent || sync.partialSync) && version < 5)
    throw new Error("Content/partial sync requires explicit settings version 5.");
  for (const key of ["maxFileSizeMiB", "maxDirectorySizeMiB"]) {
    const limit = sync[key];
    if (limit === undefined) continue;
    if (version < 9) throw new Error(`sync.${key} requires explicit settings version 9.`);
    if (
      typeof limit !== "number" ||
      !Number.isInteger(limit) ||
      limit <= 0 ||
      !Number.isSafeInteger(limit * 1_048_576)
    ) {
      throw new Error(
        `Invalid pi-sync settings: sync.${key} must be a positive whole number of MiB with a safe byte count.`,
      );
    }
  }
  for (const key of ["mergeContent", "partialSync"])
    if (sync[key] !== undefined && typeof sync[key] !== "boolean") throw new Error(`${key} must be boolean.`);
  validateRetiredSyncPreferences(sync);
  if (sync.mergeSettings !== undefined && typeof sync.mergeSettings !== "boolean")
    throw new Error("mergeSettings must be boolean.");
  const hasStartup = Object.hasOwn(sync, "onStartup");
  const hasShutdown = Object.hasOwn(sync, "onShutdown");
  if (hasStartup || hasShutdown) {
    if (version < 10) throw new Error("sync.onStartup and sync.onShutdown require explicit settings version 10.");
    if (!hasStartup || !hasShutdown) {
      throw new Error(
        `Invalid pi-sync settings: sync setup “${name}” requires both sync.onStartup and sync.onShutdown.`,
      );
    }
    if (Object.hasOwn(sync, "automatic") || Object.hasOwn(sync, "automaticTransfer")) {
      throw new Error(
        `Invalid pi-sync settings: sync setup “${name}” cannot combine onStartup and onShutdown with automatic or automaticTransfer.`,
      );
    }
    const { onStartup, onShutdown } = sync;
    if (onStartup !== "off" && onStartup !== "check" && onStartup !== "pull" && onStartup !== "sync") {
      throw new Error(
        `Invalid pi-sync settings: sync setup “${name}” sync.onStartup must be "off", "check", "pull", or "sync".`,
      );
    }
    if (onShutdown !== "off" && onShutdown !== "push" && onShutdown !== "sync") {
      throw new Error(
        `Invalid pi-sync settings: sync setup “${name}” sync.onShutdown must be "off", "push", or "sync".`,
      );
    }
    return;
  }
  if (sync.automaticTransfer !== undefined && typeof sync.automaticTransfer !== "boolean") {
    throw new Error(`Invalid pi-sync settings: sync setup “${name}” sync.automaticTransfer must be boolean.`);
  }
  if (typeof sync.automatic !== "boolean") {
    throw new Error(`Invalid pi-sync settings: sync setup “${name}” sync.automatic must be boolean.`);
  }
}

function mixedSetupError(type: string, name: string): never {
  throw new Error(`Invalid pi-sync settings: ${type} sync setup “${name}” mixes backend fields.`);
}

export function validateUniqueRemoteSyncSetups(setups: Record<string, unknown>, connections: Record<string, unknown>) {
  const identities = new Map<string, string>();
  for (const name of Object.keys(setups)) {
    const setup = requireOwnObject(setups, name, "sync setup") as unknown as SyncSetupSettings;
    const connection = requireOwnObject(
      connections,
      setup.storage.connection,
      "storage connection",
    ) as unknown as StorageConnectionSettings;
    const identity = effectiveSyncSetupRemoteIdentity(setup, connection);
    const existing = identities.get(identity);
    if (existing) {
      throw new Error(
        `Invalid pi-sync settings: sync setups “${existing}” and “${name}” use the same normalized remote location.`,
      );
    }
    identities.set(identity, name);
  }
}

export function effectiveSyncSetupRemoteIdentity(setup: SyncSetupSettings, connection: StorageConnectionSettings) {
  const storagePath = normalizeStoragePath(setup.storage.path);
  if (connection.type === "git") {
    return JSON.stringify([
      "git",
      normalizeGitRemoteIdentity(connection.remote),
      normalizeGitBranch(setup.storage.branch),
      normalizeGitDirectory(storagePath),
    ]);
  }
  if (connection.type === "webdav") {
    return JSON.stringify([
      "webdav",
      normalizeWebDavIdentityUrl(connection.url),
      connection.credentials.username.trim(),
      normalizeWebDavPath(storagePath),
    ]);
  }
  return JSON.stringify([
    "s3",
    normalizeEndpointIdentity(connection.endpoint),
    normalizeS3Bucket(setup.storage.bucket),
    storagePath,
  ]);
}

function rejectLegacyFields(value: Record<string, unknown>, fields: readonly string[], context: string) {
  const field = fields.find((candidate) => Object.hasOwn(value, candidate));
  if (field) {
    throw new Error(`Invalid pi-sync settings: ${context} contains unsupported version 1/2 field “${field}”.`);
  }
}

function requireNamedObjectMap(value: unknown, field: string, itemLabel: string) {
  const result = requireRecord(value, field);
  for (const name of Object.keys(result)) validateConfigName(name, itemLabel);
  return result;
}

function requireOwnObject(value: Record<string, unknown>, key: string, label: string) {
  const item = ownObject(value, key);
  if (!item) throw new Error(`Invalid pi-sync settings: ${label} “${key}” must be an object.`);
  return item;
}

export function ownObject<T extends object>(value: Record<string, unknown>, key: string): T | undefined {
  if (!Object.hasOwn(value, key)) return undefined;
  const item = value[key];
  return item && typeof item === "object" && !Array.isArray(item) ? (item as T) : undefined;
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid pi-sync settings: ${field} must be an object.`);
  }
  return value as Record<string, unknown>;
}

export function validateConfigName(value: string, field: string) {
  if (
    !value.trim() ||
    value !== value.trim() ||
    value.length > 100 ||
    value === "__proto__" ||
    value === "prototype" ||
    value === "constructor" ||
    hasControlCharacter(value)
  ) {
    throw new Error(`Invalid pi-sync settings: invalid ${field} name.`);
  }
}

export function requiredString(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim() || hasControlCharacter(value)) {
    throw new Error(`Invalid pi-sync settings: ${field} must be a non-empty string.`);
  }
  return value.trim();
}

function requiredCanonicalReference(value: unknown, field: string) {
  const normalized = requiredString(value, field);
  if (value !== normalized) {
    throw new Error(`Invalid pi-sync settings: ${field} must not have surrounding whitespace.`);
  }
  return normalized;
}

function optionalCanonicalReference(value: unknown, field: string) {
  const normalized = optionalString(value, field);
  if (normalized !== undefined && value !== normalized) {
    throw new Error(`Invalid pi-sync settings: ${field} must not have surrounding whitespace.`);
  }
  return normalized;
}

function requiredSecret(value: unknown, field: string) {
  if (typeof value !== "string" || !value || hasControlCharacter(value)) {
    throw new Error(`Invalid pi-sync settings: ${field} must be configured.`);
  }
  return value;
}

export function optionalString(value: unknown, field: string) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || hasControlCharacter(value)) {
    throw new Error(`Invalid pi-sync settings: ${field} must be a string.`);
  }
  return value.trim() || undefined;
}

export function normalizeStoragePath(value: string) {
  if (value.trim() === "." || value.trim() === "./") return "./";
  const normalized = value.trim().replace(/^\/+|\/+$/gu, "");
  if (
    !normalized ||
    normalized.length > 1024 ||
    normalized.startsWith("-") ||
    normalized.includes("\\") ||
    hasControlCharacter(normalized) ||
    normalized.split("/").some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("Invalid pi-sync settings: storage.path must be a safe relative path.");
  }
  return normalized;
}

export function normalizeS3Endpoint(value: string) {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Invalid pi-sync S3 endpoint.");
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Invalid pi-sync S3 endpoint: HTTPS is required except for loopback.");
  }
  url.pathname = url.pathname.replace(/\/+$/gu, "");
  return url.toString().replace(/\/$/u, "");
}

export function normalizeS3Bucket(value: string | undefined) {
  const bucket = requiredString(value, "S3 bucket");
  if (bucket.includes("/") || bucket.includes("\\") || bucket.startsWith("-")) {
    throw new Error("Invalid pi-sync S3 bucket.");
  }
  return bucket;
}

function hasControlCharacter(value: string) {
  return /[\p{Cc}]/u.test(value);
}

export function isCloudflareR2Endpoint(endpoint: string | undefined) {
  const value = endpoint?.trim();
  if (!value) return false;
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === "r2.cloudflarestorage.com" || hostname.endsWith(".r2.cloudflarestorage.com");
  } catch {
    return false;
  }
}

export function ownRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
