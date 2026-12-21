import type { RecoveryBackend } from "../backends/sync-backend.js";
import type { CommandOptions } from "../commands/command-types.js";
import type { EngineContext as ExtensionCommandContext, EngineContext as ExtensionContext } from "../host.js";
import { syncSessionsSelected } from "../policy/directory.js";
import { sameLocalFields } from "../policy/local-fields.js";
import { inspectRemoteSelection } from "../policy/selection.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { portableSnapshot } from "../snapshot/local-fields.js";
import {
  effectiveSessionRoot,
  requireStableMergeSessionRoot,
  snapshotOptionsForContext,
} from "../snapshot/session-paths.js";
import { observeSnapshot } from "../snapshot/snapshot.js";
import { pruneMergeBaselines } from "../state/merge-baseline-store.js";
import { readStateForConfig, syncStateFingerprint } from "../state/sync-state-store.js";
import { authorizeAutomatic } from "../sync/automatic-policy.js";
import { pruneCompletedConflicts } from "../sync/conflict-retention.js";
import { applyMergedSnapshot } from "../sync/merge-apply.js";
import { readSnapshotForHead, requireCompatibleRemoteSelection } from "../sync/remote-snapshot.js";
import type { StartupTimings } from "../sync/startup-timings.js";
import { captureMutationOwner, protectedSessionPaths } from "../sync/sync-local.js";
import { fileHashMap, sameHashes } from "../sync/sync-state.js";
import { validateMergeApplyReview } from "../sync/transfer-freshness.js";
import { transferSizeDetails, transferSizeLimitsEnabled } from "../sync/transfer-size-limits.js";
import { TransferSizeError } from "../transfer-errors.js";
import { acceptedState, matchesAcceptedState, writeAcceptedState } from "./merge-acceptance.js";
import { clearMergeJournal, type MergeJournal, mergeJournalIdentity, sameMergeRecoveryHead } from "./merge-journal.js";

export async function completeJournal(
  ctx: ExtensionContext | ExtensionCommandContext,
  config: AnySyncConfig,
  backend: RecoveryBackend,
  journal: MergeJournal,
  {
    validate,
    validateFresh,
    validateOwner,
  }: { validate: () => Promise<void>; validateFresh: () => Promise<void>; validateOwner: () => void },
  timings: StartupTimings,
  options: CommandOptions,
  _isCurrent?: () => boolean,
) {
  const { auto, signal } = options;
  const validateMutation = () => {
    validateOwner();
    if (auto) authorizeAutomatic(ctx, options, config, "sync");
  };
  if (
    journal.identity !== mergeJournalIdentity(config, backend.identity) ||
    !sameLocalFields(journal.upload.localFields, config.localFields)
  )
    throw new Error(
      "Merge journal belongs to a different setup, selection or local-field policy; preserve it for reviewed recovery.",
    );
  await validateFresh();
  const sessionRoot =
    config.scope === "agent-directory" || syncSessionsSelected(config)
      ? await effectiveSessionRoot(ctx, config, signal)
      : undefined;
  await validate();
  if (sessionRoot !== undefined && journal.sessionRoot !== sessionRoot) {
    throw new Error(
      "Merge journal session root is missing or differs from this context; preserve its journal and backup for review.",
    );
  }
  const snapshotOptions = { ...snapshotOptionsForContext(ctx, config), sessionDir: sessionRoot, signal };
  const head = await timings.measure("transfer remote head", () => backend.readHead(signal));
  await validate();
  const readRetirementEvidence = async () => {
    const state = await timings.measure("transfer state read", () => readStateForConfig(config));
    await validateFresh();
    const local = await timings.measure("transfer local snapshot", () => observeSnapshot(snapshotOptions));
    validateMutation();
    const latest = await timings.measure("transfer remote head", () => backend.readHead(signal));
    validateMutation();
    if (!sameMergeRecoveryHead(backend, head, latest))
      throw new Error("Remote head changed during merge recovery; journal and backup retained.");
    await validateFresh();
    return {
      sameBaseline: syncStateFingerprint(state) === journal.stateIdentity,
      sameLocal: sameHashes(fileHashMap(local), fileHashMap(journal.before)),
    };
  };
  if (
    journal.committedHead?.snapshotId === journal.upload.id &&
    typeof journal.committedHead.revision === "string" &&
    journal.committedHead.revision &&
    (!head || !backend.sameRevision(head.revision, journal.committedHead.revision))
  ) {
    const state = await timings.measure("transfer state read", () => readStateForConfig(config));
    await validate();
    if (
      matchesAcceptedState(state, config, journal.committedHead, journal.accepted ?? journal.after, journal.progress)
    ) {
      await clearMergeJournal(config);
      await validate();
      await pruneMergeBaselines(config, state, captureMutationOwner(ctx, signal));
      await validate();
      return true;
    }
  }

  if (
    !journal.committedHead &&
    head &&
    (backend.sameRevision(head.revision, journal.expectedHead.revision) ||
      backend.matchesUncommittedRecoveryHead?.(head, journal.expectedHead))
  ) {
    if (!journal.publicationTracked)
      throw new Error(
        "An older merge may still publish. An unchanged head cannot rule out a late write. Keep the journal and backup; check again with /sync sync.",
      );
    const { sameBaseline, sameLocal } = await readRetirementEvidence();
    validateMutation();
    if (!sameBaseline || !sameLocal) {
      throw new Error(
        "Uncertain publication is not active, but local content or baseline changed; keep the journal for reviewed recovery.",
      );
    }
    await clearMergeJournal(config);
    return false;
  }
  if (journal.applyOnly && (!head || !backend.sameRevision(head.revision, journal.expectedHead.revision))) {
    const { sameBaseline, sameLocal } = await readRetirementEvidence();
    validateMutation();
    if (sameBaseline && sameLocal) {
      await clearMergeJournal(config);
      return false;
    }
    throw new Error("Apply-only remote head advanced after local changes; preserve the journal for reviewed recovery.");
  }
  if (
    !head ||
    head.snapshotId !== journal.upload.id ||
    (journal.committedHead && !backend.sameRevision(head.revision, journal.committedHead.revision))
  ) {
    throw new Error(
      "Publication outcome cannot be reconciled with the current remote head. Journal and backup retained; do not retry publication or restore old bytes blindly.",
    );
  }
  const observed = await timings.measure("transfer snapshot download", () =>
    readSnapshotForHead(backend, head, signal),
  );
  requireCompatibleRemoteSelection(config, observed);
  if (
    !sameHashes(fileHashMap(observed), fileHashMap(journal.upload)) ||
    JSON.stringify(observed.selection) !== JSON.stringify(journal.upload.selection) ||
    observed.version !== journal.upload.version
  )
    throw new Error("Remote snapshot does not match the recorded merge publication.");
  const state = await timings.measure("transfer state read", () => readStateForConfig(config));
  if (matchesAcceptedState(state, config, head, journal.accepted ?? journal.after, journal.progress)) {
    await validateFresh();
    await clearMergeJournal(config);
    await validate();
    await pruneMergeBaselines(config, state, captureMutationOwner(ctx, signal));
    await validate();
    return true;
  }
  if (syncStateFingerprint(state) !== journal.stateIdentity) {
    throw new Error("Sync baseline changed after the interrupted merge; preserve its journal and review recovery.");
  }
  if (inspectRemoteSelection(config.include, observed, config.exclude, config).kind !== "same")
    throw new Error(
      "Pending merge has unavailable remote selection metadata; preserve its journal and backup for review.",
    );
  const requireReviewedApplyImage = journal.applyOnly && transferSizeLimitsEnabled(config);
  if (requireReviewedApplyImage) {
    const selected = journal.accepted ?? portableSnapshot(journal.after, config.localFields);
    const details = transferSizeDetails(config, [{ side: "Local", files: selected.files }]);
    if (details) {
      const { sameBaseline, sameLocal } = await readRetirementEvidence();
      if (sameBaseline && sameLocal) {
        await clearMergeJournal(config);
        throw new TransferSizeError(`Transfer blocked by size limits. ${details}`);
      }
      throw new TransferSizeError(
        `Transfer blocked by size limits. The local apply is not verified. Keep the journal and backup. Review the limits before retrying /sync sync. ${details}`,
      );
    }
  }
  if (sessionRoot !== undefined) requireStableMergeSessionRoot(journal.before, journal.after, config.scope);
  await validateFresh();
  const protectedPaths = protectedSessionPaths(ctx, sessionRoot);
  if (auto) await validateMergeApplyReview(backend, config, head, journal.stateIdentity, validateFresh, signal);
  await timings.measure("transfer local apply", () =>
    applyMergedSnapshot(
      journal.before,
      journal.after,
      protectedPaths,
      { ...snapshotOptions, validateMutation, requireReviewedApplyImage },
      validate,
      ctx.sessionManager.getSessionFile?.(),
    ),
  );
  await validate();
  const headAtAcceptance = await timings.measure("transfer remote head", () => backend.readHead(signal));
  await validate();
  if (!sameMergeRecoveryHead(backend, headAtAcceptance, head))
    throw new Error("Remote changed during merged apply; journal and backup retained for review.");
  await timings.measure("transfer baseline write", () =>
    writeAcceptedState(config, head, journal.accepted ?? journal.after, validateFresh, journal.progress),
  );
  await validateFresh();
  await clearMergeJournal(config);
  await validate();
  await timings.measure("transfer cleanup", () =>
    pruneMergeBaselines(
      config,
      acceptedState(config, head, journal.accepted ?? journal.after, journal.progress),
      captureMutationOwner(ctx, signal),
    ),
  );
  await validate();
  await timings.measure("transfer cleanup", () =>
    pruneCompletedConflicts(
      config,
      backend.identity,
      acceptedState(config, head, journal.accepted ?? journal.after, journal.progress),
      journal.accepted ?? journal.after,
      journal.upload,
      captureMutationOwner(ctx, signal),
    ),
  );
  await validate();
  return true;
}
