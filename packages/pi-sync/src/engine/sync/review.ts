import { type EngineContext, engineHost, type ReviewRequest } from "../host.js";
import type { CommonSyncConfig } from "../settings/settings-types.js";
import type { Snapshot } from "../snapshot/snapshot-types.js";
import { reviewOutsideLock } from "../state/lock.js";
import { transferChanges } from "./transfer-changes.js";

export function reviewPolicy(config: CommonSyncConfig) {
  return {
    setupName: config.setupName,
    scope: config.scope,
    exclude: config.exclude && [...config.exclude],
    reinclude: config.reinclude && [...config.reinclude],
  };
}

export function applyReview(
  config: CommonSyncConfig,
  destination: string,
  local: Snapshot,
  remote: Snapshot,
  protectedPaths: ReadonlySet<string>,
  additionalRemovals: readonly string[],
) {
  const changes = transferChanges(local, remote, protectedPaths);
  const known = new Set(changes.map((change) => change.path));
  for (const filePath of additionalRemovals) {
    if (!known.has(filePath) && !protectedPaths.has(filePath)) {
      changes.push({ path: filePath, action: "Delete" });
      known.add(filePath);
    }
  }
  return {
    ...reviewPolicy(config),
    destination,
    sessions: Boolean(remote.syncSessions),
    changes,
    protectedCount: protectedPaths.size,
    caseCleanup: additionalRemovals.length > 0,
  };
}

export function currentOwner(validate: () => void) {
  return () => {
    try {
      validate();
      return true;
    } catch {
      return false;
    }
  };
}

export async function confirmReview(
  ctx: EngineContext,
  request: ReviewRequest,
  signal: AbortSignal | undefined,
  isCurrent: () => boolean,
) {
  if (signal?.aborted || !isCurrent()) return false;
  const result = await reviewOutsideLock(
    async () => (await engineHost().review(ctx, request, signal, isCurrent)) === true,
  );
  return !signal?.aborted && isCurrent() && result;
}

export async function confirmTransferReview(
  ctx: EngineContext,
  request: ReviewRequest,
  signal: AbortSignal | undefined,
  validate: () => void,
) {
  validate();
  const confirmed = await confirmReview(ctx, request, signal, currentOwner(validate));
  validate();
  return confirmed;
}
