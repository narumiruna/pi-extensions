import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { runConfirmation } from "@narumitw/pi-tui-kit";
import { inspectLock } from "../engine/state/lock.js";
import { describeLock } from "../engine/state/lock-policy.js";
import { inspectOperationAvailability, operationCanRecover } from "../engine/state/operation-availability.js";
import { errorMessage } from "../engine/sync/sync-errors.js";
import { safeTerminalText } from "../engine/text.js";
import type { RunRoute } from "./cancellable-operation.js";
import type { ManagerDescription } from "./manager-state.js";

export type RecoveryDisposition = "restored" | "stay" | "close";

export async function recoverSyncAccess(
  ctx: ExtensionCommandContext,
  manager: ManagerDescription,
  runRoute: RunRoute,
  sessionSignal: AbortSignal | undefined,
  actionSignal: AbortSignal,
): Promise<RecoveryDisposition> {
  const operation = manager.operation;
  if (!operation || !operationCanRecover(operation)) {
    ctx.ui.notify("Operation status changed. Refresh the manager before retrying recovery.", "warning");
    return "stay";
  }
  const signal = sessionSignal ? AbortSignal.any([sessionSignal, actionSignal]) : actionSignal;
  if (signal.aborted) return "close";
  const unreadable = operation.kind === "recoverable-unreadable";
  const details = unreadable
    ? "Pi-sync cannot verify who owns the unreadable lock. Close other Pi sessions that may be syncing before continuing."
    : `Owner exited: ${describeLock(operation.lock)}`;
  const confirmation = await runConfirmation(ctx, {
    title: "Restore sync access?",
    message: [
      details,
      "",
      "Continue only if you verified that no sync or remote write is pending.",
      "This removes only the local operation lock. It does not recover a merge or verify a publication.",
      "It does not change settings, local files, sync state, or remote data.",
    ].join("\n"),
    confirmLabel: "Remove local lock and continue",
    cancelLabel: "Cancel",
    signal,
    isCurrent: () => !signal.aborted,
    onError: (_currentCtx, error) => {
      ctx.ui.notify(`Recovery confirmation failed: ${safeTerminalText(errorMessage(error))}`, "error");
    },
  });
  if (confirmation.kind === "stale") return "close";
  if (confirmation.kind === "closed") {
    if (confirmation.reason === "close") return "close";
    if (!signal.aborted) {
      ctx.ui.notify("Recovery cancelled; the local operation lock was not changed.", "info");
    }
    return "stay";
  }
  if (confirmation.kind !== "confirmed") return "stay";
  if (signal.aborted) return "close";
  const current = await inspectLock();
  if (signal.aborted) return "close";
  if (
    unreadable ? current.status !== "unreadable" : current.status !== "valid" || current.lock.id !== operation.lock.id
  ) {
    ctx.ui.notify("Operation status changed. Review the current lock before restoring access.", "warning");
    return "stay";
  }
  await runRoute(unreadable ? "unlock --stale" : "unlock", signal);
  if (signal.aborted) return "close";
  const latest = await inspectOperationAvailability();
  if (signal.aborted) return "close";
  return latest.kind === "free" ? "restored" : "stay";
}
