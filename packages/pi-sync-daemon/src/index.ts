export type { ConnectionOptions, QueueReleaseDelivery } from "./client.js";
export {
  DaemonConnection,
  DaemonError,
  ensureDaemon,
  findDaemon,
  requestDaemon,
  stopDaemon,
  waitForDaemonExit,
} from "./client.js";
export {
  type DaemonRecoveryTarget,
  inspectDaemonRecovery,
  stopDaemonForRecovery,
} from "./daemon-recovery.js";
export { DaemonUpgradeBlockedError } from "./daemon-startup.js";
export { inspectDaemonStatus } from "./daemon-status.js";
export { type DiffReviewInventory, type DiffReviewPreview, parseDiffReviewInventory } from "./diff-review-protocol.js";
export type { DocumentView } from "./document.js";
export { documentFingerprint } from "./document.js";
export type { EngineContext, EngineHost, EngineSession, ReviewRequest } from "./engine/host.js";
export { type ForegroundTransferIntent, isDestinationConflict } from "./foreground-transfer.js";
export { modelSignature } from "./model-signature.js";
export type {
  Callback,
  ClientContact as ContactState,
  ClientEvent,
  ClientFacts,
  ClientHandoff,
  Identity,
  JobView,
  RemoteError,
} from "./protocol.js";
export { MAX_SETTINGS_BYTES, OWNERSHIP_CLEANUP_REQUIRED, PROTOCOL_VERSION } from "./protocol.js";
export { createSessionPresence, type SessionPresence } from "./session-presence.js";
