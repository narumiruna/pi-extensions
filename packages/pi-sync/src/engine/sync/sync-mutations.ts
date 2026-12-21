import { createSyncBackend, type SyncBackendFactory } from "../backends/backend-factory.js";
import type { CommandOptions } from "../commands/command-types.js";
import type { EngineContext as ExtensionCommandContext, EngineContext as ExtensionContext } from "../host.js";
import { mergeSync } from "../merge/merged-sync.js";
import { syncSelectionHasContent } from "../policy/include.js";
import { loadConfig, syncCheckConfigFingerprint } from "../settings/config.js";
import { readStateForConfig } from "../state/sync-state-store.js";
import { initialSync } from "../transfer/initial-sync.js";
import { authorizeAutomatic } from "./automatic-policy.js";
import { readMergeJournal } from "./merge-journal.js";
import { hasPendingPublication, PENDING_PUBLICATION, verifyPendingPublication } from "./publication-recovery.js";
import { throwIfAborted } from "./signals.js";
import { captureMutationOwner } from "./sync-local.js";

export { pull } from "../transfer/pull.js";
export { push } from "../transfer/push.js";
export { rollback } from "../transfer/sync-rollback.js";
export { PublicationStatePersistenceError, RollbackPublicationError } from "./sync-errors.js";
export { backupLocal } from "./sync-local.js";

export async function syncBoth(
  ctx: ExtensionCommandContext | ExtensionContext,
  options: CommandOptions,
  factory: SyncBackendFactory = createSyncBackend,
) {
  if (options.directionalAction) throw new Error("Single-action transfer cannot authorize bidirectional Sync.");
  const validateMutation = captureMutationOwner(ctx, options.signal);
  const config = await loadConfig(options.setup);
  throwIfAborted(options.signal);
  options.background?.validate(config);
  const pendingPublication = await hasPendingPublication(config);
  if (
    options.publicationReviewFingerprint !== undefined &&
    (!pendingPublication || options.publicationReviewFingerprint !== syncCheckConfigFingerprint(config))
  )
    throw new Error("Publication evidence changed; reopen the manager to review the current setup.");
  if (pendingPublication) {
    if (options.auto || options.agentRetryRefusal || options.recoveryOnly) throw new Error(PENDING_PUBLICATION);
    const backend = await factory(config);
    validateMutation();
    const merge = await verifyPendingPublication(config, backend, validateMutation, options.signal);
    if (!merge) {
      ctx.ui.notify(
        "Verified the interrupted publication. No new transfer ran. Run /sync sync again to review current changes.",
        "info",
      );
      return "applied" as const;
    }
    if (
      syncCheckConfigFingerprint(config) !== syncCheckConfigFingerprint(await loadConfig(options.setup, options.signal))
    )
      throw new Error("Settings changed during publication recovery. Review the retained journal.");
    return mergeSync(ctx, { ...options, recoveryOnly: true }, () => backend);
  }
  if (options.agentRetryRefusal) {
    options.validateAgentRetryPolicy?.(config);
    if (!config.agentMode || options.auto || options.background || !ctx.hasUI)
      throw new Error("Enable Autonomous sync and use the foreground manager to retry a cached refusal.");
    const state = await readStateForConfig(config);
    validateMutation();
    const pending = await readMergeJournal(config);
    validateMutation();
    if (!syncSelectionHasContent(config) || !state.lastAppliedSnapshot || pending)
      throw new Error("Retry requires an accepted baseline and no pending journal. Use Sync now or reviewed recovery.");
    return mergeSync(ctx, options, factory);
  }
  authorizeAutomatic(ctx, options, config, "sync");
  if (syncSelectionHasContent(config) && options.auto) return mergeSync(ctx, options, factory);
  if (options.recoveryOnly) return mergeSync(ctx, options, factory);
  if (!options.auto && syncSelectionHasContent(config) && (await readMergeJournal(config)))
    return mergeSync(ctx, options, factory);
  const state = await readStateForConfig(config);
  throwIfAborted(options.signal);
  if (!options.auto && syncSelectionHasContent(config) && state.lastAppliedSnapshot)
    return mergeSync(ctx, options, factory);
  if (!syncSelectionHasContent(config)) {
    options.noteDebugOutcome?.("skipped");
    if (!options.silent) {
      ctx.ui.notify(
        `Sync setup “${config.setupName}” includes no files. Choose included content in /sync Settings before syncing.`,
        "warning",
      );
    }
    return;
  }
  return initialSync(ctx, options, config, state, factory, validateMutation);
}
