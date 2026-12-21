import type { CommandOptions } from "../engine/commands/command-types.js";
import { type EngineContext, engineHost } from "../engine/host.js";
import { assertNoRetiredRuleJournal } from "../engine/settings/retired-ignore-recovery.js";
import type { AnySyncConfig } from "../engine/settings/settings-types.js";
import { pendingTransactionEntries } from "../engine/snapshot/snapshot-transaction-directory.js";
import { AutomaticStop } from "../engine/sync/automatic-policy.js";
import { errorMessage } from "../engine/sync/sync-errors.js";

export const LOCAL_RECOVERED_NOTICE =
  "Recovered an interrupted local write. No new transfer ran; review the files before retrying.";

export async function recoverLocalTransactions(ctx: EngineContext, signal: AbortSignal) {
  assertNoRetiredRuleJournal();
  const pending = await pendingTransactionEntries();
  signal.throwIfAborted();
  if (!pending.length) return false;
  engineHost().validateWrite?.();
  const { initializeSync } = await import("../engine/sync/initialization.js");
  signal.throwIfAborted();
  await initializeSync(ctx, signal);
  await assertLocalRecoveryCleared();
  signal.throwIfAborted();
  return true;
}

export async function assertLocalRecoveryCleared() {
  assertNoRetiredRuleJournal();
  if ((await pendingTransactionEntries()).length)
    throw new Error(
      "Local transfer outcome is not verified. Preserve the journal and backups; review /sync diff before starting another transfer.",
    );
}

export async function assertAutomaticRecoveryCleared(config: AnySyncConfig, transferError?: unknown) {
  const { requireNoMergeJournal } = await import("../engine/recovery/merge-journal.js");
  try {
    await assertLocalRecoveryCleared();
    await requireNoMergeJournal(config);
  } catch (cause) {
    const failure = transferError === undefined ? "" : `${errorMessage(transferError)} `;
    throw new AutomaticStop("recovery", `${failure}Recovery required. Keep journals and backups and review /sync.`, {
      cause: transferError ?? cause,
    });
  }
}

export async function reconcileInterruptedTransfer(
  ctx: EngineContext,
  options: CommandOptions,
  reconcile: (ctx: EngineContext, options: CommandOptions) => Promise<"applied" | "cancelled" | "archived" | undefined>,
) {
  const [{ loadConfigForCheck }, { readMergeJournal }] = await Promise.all([
    import("../engine/settings/config.js"),
    import("../engine/recovery/merge-journal.js"),
  ]);
  const config = await loadConfigForCheck(options.setup, options.signal);
  if (!(await readMergeJournal(config))) return;
  options.signal?.throwIfAborted();
  return reconcile(ctx, {
    ...options,
    setup: config.setupName,
    auto: false,
    background: undefined,
    reload: false,
    silent: false,
    directionalAction: undefined,
    recoveryOnly: true,
  });
}
