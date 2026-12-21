import type { RemoteHead } from "../backends/sync-backend.js";
import type { SyncDecision } from "./sync-decision.js";

export class PublicationStatePersistenceError extends Error {
  readonly head: RemoteHead;
  readonly backupPath?: string;

  constructor(head: RemoteHead, cause: unknown, backupPath?: string) {
    super(
      `Remote publication ${head.snapshotId} is active, but local sync state could not be saved${backupPath ? `; local backup: ${backupPath}` : ""}: ${errorMessage(cause)}`,
      { cause },
    );
    this.name = "PublicationStatePersistenceError";
    this.head = head;
    this.backupPath = backupPath;
  }
}

export class RollbackPublicationError extends Error {
  readonly backupPath: string;

  constructor(backupPath: string, cause: unknown) {
    super(`Rollback applied locally with backup ${backupPath}, but remote publication failed: ${errorMessage(cause)}`, {
      cause,
    });
    this.name = "RollbackPublicationError";
    this.backupPath = backupPath;
  }
}

export class SyncPeerError extends Error {
  constructor(
    readonly stage: "preflight" | "write",
    probeFailure?: { cause: unknown },
  ) {
    const next =
      stage === "preflight"
        ? "Wait for the session to finish or switch, then retry in /sync."
        : "Keep any journals and backups for recovery. Retry after the session finishes or switches.";
    super(
      probeFailure
        ? "Cannot verify Pi session presence. Reload Pi, then retry the action in /sync."
        : `A live Pi session or session transition protects a target path. ${next}`,
      probeFailure,
    );
  }
}

export class SetupPullRequiresUiError extends Error {}

export class SyncDecisionRequiredError extends Error {
  readonly decision: SyncDecision;

  constructor(decision: SyncDecision) {
    super(decision.directMessage);
    this.name = "SyncDecisionRequiredError";
    this.decision = decision;
  }
}

export function isSyncDecisionRequiredError(error: unknown): error is SyncDecisionRequiredError {
  return error instanceof SyncDecisionRequiredError;
}

export function errorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[\p{Cc}]/gu, "?");
}
