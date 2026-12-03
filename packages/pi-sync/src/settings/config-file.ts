export type * from "../engine/settings/config-file.js";
export {
  activeLocalConfigPath,
  consumeLocalConfigMigrationNotice,
  createLocalConfigDocument,
  legacyLocalConfigPath,
  localConfigPath,
  quarantineAndRemoveConfigIfMatches,
  readActiveLocalConfigDocumentForRepair,
  readMigratingLocalConfigDocument,
  replaceLocalConfigDocument,
  updateLocalConfigDocument,
  withConfigFilePublicationForTest,
  withConfigPublicationReadyHookForTest,
  withConfigQuarantinedHookForTest,
  withConfigReplacementInstalledHookForTest,
  withLocalConfigFileLock,
  withMissingConfigReadProbeHookForTest,
} from "../engine/settings/config-file.js";
