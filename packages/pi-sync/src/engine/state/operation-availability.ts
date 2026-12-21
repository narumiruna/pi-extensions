import { lstatSync } from "node:fs";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { errorMessage } from "../sync/sync-errors.js";
import { inspectLock, isLockGuardHeld, type LockInspection, lockOwner } from "./lock.js";
import { canReclaim } from "./lock-policy.js";
import type { LockFile } from "./state-types.js";
import { PENDING_PUBLICATION, publicationReceiptPath, statePathForConfig } from "./sync-state-store.js";

export type OperationAvailability =
  | { kind: "free"; abandoned?: LockFile }
  | { kind: "unverified"; lock: LockFile }
  | { kind: "live"; lock: LockFile }
  | { kind: "busy"; lock?: LockFile; metadata: LockInspection["status"] }
  | { kind: "recoverable-stale"; lock: LockFile }
  | { kind: "recoverable-unreadable" }
  | { kind: "inspection-error"; message: string };

interface OperationInspectionDependencies {
  inspectMetadata(): Promise<LockInspection>;
  inspectGuard(): Promise<boolean>;
}

const DEFAULT_INSPECTION_DEPENDENCIES: OperationInspectionDependencies = {
  inspectMetadata: inspectLock,
  inspectGuard: isLockGuardHeld,
};

export async function inspectOperationAvailability(
  dependencies: OperationInspectionDependencies = DEFAULT_INSPECTION_DEPENDENCIES,
): Promise<OperationAvailability> {
  try {
    const metadata = await dependencies.inspectMetadata();
    const guardHeld = await dependencies.inspectGuard();
    return classifyOperationAvailability(metadata, guardHeld);
  } catch (error) {
    return { kind: "inspection-error", message: errorMessage(error) };
  }
}

export function classifyOperationAvailability(metadata: LockInspection, guardHeld: boolean): OperationAvailability {
  if (metadata.status === "valid") {
    const owner = lockOwner(metadata.lock);
    if (owner !== "exited") return { kind: owner, lock: metadata.lock };
  }
  if (guardHeld) {
    return {
      kind: "busy",
      metadata: metadata.status,
      ...(metadata.status === "valid" ? { lock: metadata.lock } : {}),
    };
  }
  if (metadata.status === "valid") {
    return canReclaim(metadata.lock)
      ? { kind: "free", abandoned: metadata.lock }
      : { kind: "recoverable-stale", lock: metadata.lock };
  }
  if (metadata.status === "unreadable") return { kind: "recoverable-unreadable" };
  return { kind: "free" };
}

export function transferRecoveryNotice(config: AnySyncConfig, operation: OperationAvailability) {
  if (operation.kind === "live" || operation.kind === "busy") return;
  try {
    const state = statePathForConfig(config);
    if (lstatSync(publicationReceiptPath(config), { throwIfNoEntry: false })) {
      return { kind: "publication" as const, message: PENDING_PUBLICATION };
    }
    if (lstatSync(`${state}.merge-journal.json`, { throwIfNoEntry: false })) {
      return {
        kind: "merge" as const,
        message: "Merge recovery needed. Run /sync sync to check the journal. Keep the journal and backups.",
      };
    }
  } catch {
    return { kind: "unknown" as const, message: "Cannot check recovery records. Verify access before retrying." };
  }
}

export function operationBlocksChanges(availability: OperationAvailability) {
  return availability.kind !== "free";
}

export function operationCanRecover(availability: OperationAvailability) {
  return availability.kind === "recoverable-stale" || availability.kind === "recoverable-unreadable";
}
