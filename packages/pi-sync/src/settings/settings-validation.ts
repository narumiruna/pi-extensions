export type * from "../engine/settings/settings-validation.js";
export {
  DEFAULT_ON_SWITCH,
  effectiveSyncSetupRemoteIdentity,
  isCloudflareR2Endpoint,
  normalizeOnSwitch,
  normalizeS3Bucket,
  normalizeS3Endpoint,
  normalizeStoragePath,
  optionalString,
  ownObject,
  ownRecord,
  requiredString,
  validateConfigName,
  validateSettingsDocument,
  validateUniqueRemoteSyncSetups,
} from "../engine/settings/settings-validation.js";
