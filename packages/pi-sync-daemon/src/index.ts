import type { DaemonRecoveryTarget } from "./daemon-recovery.js";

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
export { DaemonUpgradeBlockedError } from "./daemon-upgrade-error.js";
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
export type { DaemonRecoveryTarget };

export async function inspectDaemonStatus(root: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { inspectDaemonStatus } = await import("./daemon-status.js");
  signal?.throwIfAborted();
  return inspectDaemonStatus(root, signal);
}

export async function inspectDaemonRecovery(
  root: string,
  signal?: AbortSignal,
): Promise<DaemonRecoveryTarget | undefined> {
  signal?.throwIfAborted();
  const { inspectDaemonRecovery } = await import("./daemon-recovery.js");
  signal?.throwIfAborted();
  return inspectDaemonRecovery(root, signal);
}

export async function stopDaemonForRecovery(target: DaemonRecoveryTarget, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const reviewed = { ...target };
  const { stopDaemonForRecovery } = await import("./daemon-recovery.js");
  signal?.throwIfAborted();
  return stopDaemonForRecovery(reviewed, signal);
}
