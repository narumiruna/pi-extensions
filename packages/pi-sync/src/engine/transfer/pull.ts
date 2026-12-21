import { createSyncBackend, type SyncBackendFactory } from "../backends/backend-factory.js";
import type { RemoteHead, SyncBackend } from "../backends/sync-backend.js";
import type { CommandOptions } from "../commands/command-types.js";
import type { EngineContext as ExtensionCommandContext, EngineContext as ExtensionContext } from "../host.js";
import { planPull, planPullSource } from "../planning/pull-plan.js";
import { syncSessionsSelected } from "../policy/directory.js";
import { syncSelectionHasContent } from "../policy/include.js";
import { sameLocalFields } from "../policy/local-fields.js";
import { readMergeJournal, requireNoMergeJournal, retireMergeJournal } from "../recovery/merge-journal.js";
import { requireNoPendingPublication } from "../recovery/publication-recovery.js";
import { loadConfig, loadConfigForCheck, syncCheckConfigFingerprint } from "../settings/config.js";
import { overlayLocalFields, portableSnapshot } from "../snapshot/local-fields.js";
import {
  effectiveSessionRoot,
  requireStableMergeSessionRoot,
  resolvedSnapshotOptionsForContext,
  sessionDirForApply,
} from "../snapshot/session-paths.js";
import { createSnapshot, snapshotIncludesSessions } from "../snapshot/snapshot.js";
import { applySnapshot, preflightPullTargets } from "../snapshot/snapshot-apply.js";
import { pendingTransactionEntries } from "../snapshot/snapshot-transaction-directory.js";
import type { Snapshot } from "../snapshot/snapshot-types.js";
import { pruneMergeBaselines } from "../state/merge-baseline-store.js";
import { readStateForConfig, syncStateFingerprint, writeStateForConfig } from "../state/sync-state-store.js";
import {
  captureApplySource,
  inspectCaseCleanup,
  revalidateCaseCleanup,
  reviewSelectedDeletions,
} from "../sync/apply-review.js";
import { authorizeAutomatic, requireSyncWriter } from "../sync/automatic-policy.js";
import {
  checkpointDirectionalAction,
  foregroundDirectionalAction,
  localRestoreGuidance,
  notifyDirectionalSuccess,
  requireDirectionalPullBoundary,
  requireDirectionalSelection,
} from "../sync/directional-action.js";
import {
  DirectionalDestinationConflict,
  needsDirectionalForce,
  recheckDirectionalReview,
} from "../sync/directional-conflict.js";
import { confirmFieldMigration } from "../sync/field-migration.js";
import { PullOutcomeError } from "../sync/pull-outcome.js";
import { readRemoteSnapshot, sameRemoteHead } from "../sync/remote-snapshot.js";
import { throwIfAborted } from "../sync/signals.js";
import { createSyncDecision } from "../sync/sync-decision.js";
import { errorMessage } from "../sync/sync-errors.js";
import {
  backupDirectionalSnapshot,
  backupLocal,
  captureMutationOwner,
  LocalBackupVerificationError,
  maybeReload,
  protectedSessionPaths,
} from "../sync/sync-local.js";
import {
  acceptedSelection,
  fileHashMap,
  hasLocalChanges,
  hasRemoteChanges,
  sameHashes,
  syncPolicyChanged,
} from "../sync/sync-state.js";
import {
  checkLiveProtection,
  directionalApplyGuards,
  requireResolvedDirectionalProgress,
} from "../sync/transfer-freshness.js";
import { requireTransferSize, selectedPullImage, transferSizeLimitsEnabled } from "../sync/transfer-size-limits.js";
import { formatPullSummary } from "../ui/sync-format.js";
import { setSyncStatus } from "../ui/sync-status.js";
import { confirmTransferReview } from "../ui/transfer-review.js";

const VERSION = 1;

interface InitialPullEvidence {
  configIdentity: string;
  stateIdentity: string;
  sessionDir: string | undefined;
  localHashes: Record<string, string>;
  head: RemoteHead | undefined;
}

export async function pull(
  ctx: ExtensionCommandContext | ExtensionContext,
  options: CommandOptions,
  factory: SyncBackendFactory = createSyncBackend,
  initial?: InitialPullEvidence,
) {
  const action = foregroundDirectionalAction(ctx, options);
  const intent = action?.intent;
  if (action && initial) throw new Error("Single-action Pull cannot be used for initial-source selection.");
  const validateOwner = captureMutationOwner(ctx, options.signal);
  const validateCommittedOwner = captureMutationOwner(ctx);
  const strict = Boolean(action || options.auto);
  const config = strict ? await loadConfigForCheck(undefined, options.signal) : await loadConfig(options.setup);
  authorizeAutomatic(ctx, options, config, "pull");
  const validateMutation = () => {
    validateOwner();
    options.background?.validate(config);
    action?.validate(config);
  };
  validateMutation();
  const configIdentity = syncCheckConfigFingerprint(config);
  if (initial && initial.configIdentity !== configIdentity)
    throw new Error("Settings changed before initial pull; run sync again.");
  await requireNoPendingPublication(config);
  await requireNoMergeJournal(config, options);
  if (strict && (await pendingTransactionEntries()).length)
    throw new Error("A pending local transaction must be reconciled before Pull; its evidence was retained.");
  validateMutation();
  const stage = options.auto ? "startup-preflight" : "manual";
  await requireSyncWriter(stage, validateMutation);
  setSyncStatus(ctx, `pulling ${config.setupName}`, { activity: "pulling" });
  const backend = await factory(config);
  const state = await readStateForConfig(config);
  validateMutation();
  if (initial && initial.stateIdentity !== syncStateFingerprint(state))
    throw new Error("Baseline changed before initial pull; run sync again.");
  requireResolvedDirectionalProgress(state, options);
  if (
    options.auto &&
    (!state.lastAppliedSnapshot || syncPolicyChanged(state, config) || !syncSelectionHasContent(config))
  )
    throw new Error("Pull only requires an accepted baseline and matching content policy. Review /sync.");
  const snapshotOptions = await resolvedSnapshotOptionsForContext(ctx, config, options.signal);
  if (strict) snapshotOptions.sessionDir = await effectiveSessionRoot(ctx, config, options.signal);
  validateMutation();
  if (initial && initial.sessionDir !== snapshotOptions.sessionDir)
    throw new Error("Pi session storage changed before initial pull; run sync again.");
  const { local, reviewedSessionDir } = await captureApplySource(config.snapshotIdentity, snapshotOptions);
  validateMutation();
  if (initial && !sameHashes(initial.localHashes, fileHashMap(local)))
    throw new Error("Local bytes changed before initial pull; run sync again.");
  if (options.auto && hasLocalChanges(local, state, config))
    throw new Error("Local content changed. Pull only will not replace unsynced files. Review /sync.");
  let preimageRemote: Snapshot | undefined;
  const { head, snapshot, selectionState } = await readRemoteSnapshot(backend, config, options.signal, {
    ...snapshotOptions,
    ...(action
      ? {
          validateSelection: (raw: Snapshot) => {
            requireDirectionalSelection(config, state, local, raw, snapshotOptions.sessionDir);
            preimageRemote = raw;
          },
        }
      : {}),
  });
  validateMutation();
  const source = planPullSource({
    auto: options.auto,
    selectionMatches: selectionState?.kind === "same",
    remote: snapshot,
  });
  if (source.kind === "blocked")
    throw new Error("Pull only requires matching remote selection metadata. Review /sync.");
  if (initial && !matchesInitialHead(initial, backend, head))
    throw new Error("Remote changed before initial pull; run sync again.");
  const localChanged = hasLocalChanges(local, state, config);
  if (source.kind === "review") {
    throw createSyncDecision({
      kind: source.reason,
      config,
      state,
      local,
      localChanged,
      remoteChanged: false,
      directMessage: "Remote is empty. Run /sync push from a configured machine first.",
    });
  }

  const { remote } = source;
  if (!sameLocalFields(config.localFields, remote.localFields)) {
    setSyncStatus(ctx, undefined);
    throw new Error(
      "Pull requires the configured local-field policy to match the remote. To change the remote policy, review push --force from the authoritative machine first, then pull using matching rules; old history is not erased.",
    );
  }
  if (!(await confirmFieldMigration(ctx, config, state, remote, options.force, options.signal))) {
    setSyncStatus(ctx, undefined);
    return "cancelled" as const;
  }
  const logical = portableSnapshot(remote, config.localFields);
  const physical = overlayLocalFields(logical, local, config.localFields);
  if (strict || config.scope === "agent-directory") requireStableMergeSessionRoot(local, physical, config.scope);
  const reviewedProtectedPaths = protectedSessionPaths(ctx, snapshotOptions.sessionDir);
  const sizeLimited = transferSizeLimitsEnabled(config);
  if (sizeLimited) requireTransferSize(config, selectedPullImage(logical, local, reviewedProtectedPaths));
  const remoteChanged = hasRemoteChanges(remote, state, config, reviewedProtectedPaths);
  const plan = planPull({
    auto: options.auto,
    directional: Boolean(action),
    force: options.force,
    hasBaseline: Boolean(state.lastAppliedSnapshot),
    localChanged,
    remoteChanged,
  });
  if (plan.kind === "unchanged") {
    setSyncStatus(ctx, undefined);
    return plan.kind;
  }
  if (plan.kind === "review") {
    throw createSyncDecision({
      kind: plan.reason,
      config,
      state,
      local,
      remote,
      localChanged,
      remoteChanged,
      directMessage:
        "Both local and remote changed since last sync. To keep changes from both sides, open /sync and choose Sync to review a merge. A forced Pull replaces local changes; a forced Push replaces remote changes.",
    });
  }

  const validateActionBoundary = strict
    ? () =>
        requireDirectionalPullBoundary(
          ctx,
          options,
          config,
          config.scope ? physical : { ...physical, files: [...local.files, ...physical.files] },
          snapshotOptions,
          reviewedProtectedPaths,
          validateMutation,
        )
    : undefined;
  if (intent) {
    await validateActionBoundary?.();
    validateMutation();
    const conflict = needsDirectionalForce(
      intent,
      config,
      state,
      portableSnapshot(local, config.localFields),
      logical,
      reviewedProtectedPaths,
    );
    if (intent === "reject-conflicts" && conflict) {
      setSyncStatus(ctx, undefined);
      throw new DirectionalDestinationConflict();
    }
  }
  const { reviewedDeletions, preview } = await reviewSelectedDeletions(
    local,
    physical,
    snapshotOptions,
    reviewedProtectedPaths,
  );
  const caseCleanup = action || options.yes ? [] : await inspectCaseCleanup(physical, snapshotOptions);
  validateMutation();
  const forceReview = intent === "review-force";
  if (
    ((!action && !options.yes) || forceReview) &&
    !(await confirmTransferReview(
      ctx,
      forceReview
        ? "Force pull?"
        : snapshotIncludesSessions(remote)
          ? "Pull pi settings and sessions?"
          : "Pull pi settings?",
      formatPullSummary(
        config,
        backend.destination,
        preview,
        physical,
        reviewedProtectedPaths,
        caseCleanup.map((item) => item.path),
      ),
      options.signal,
      validateMutation,
      forceReview,
    ))
  ) {
    setSyncStatus(ctx, undefined);
    ctx.ui.notify("Pull cancelled.", "info");
    return "cancelled" as const;
  }

  if (forceReview) {
    await validateActionBoundary?.();
    await recheckDirectionalReview(backend, head, local, snapshotOptions, validateMutation);
  }
  if (action) {
    await checkpointDirectionalAction(options, {
      direction: "pull",
      config,
      state,
      local,
      remote: preimageRemote,
      head,
      sessionDir: snapshotOptions.sessionDir,
      protectedPaths: reviewedProtectedPaths,
    });
    validateMutation();
    await validateActionBoundary?.();
  }

  throwIfAborted(options.signal);
  const recoveringMerge = Boolean(await readMergeJournal(config));
  const requireFreshRecovery = async () => {
    validateMutation();
    const currentHead = await backend.readHead(options.signal);
    validateMutation();
    const current = await createSnapshot(config.snapshotIdentity, snapshotOptions);
    validateMutation();
    if (!sameHashes(fileHashMap(current), fileHashMap(local)) || !sameRemoteHead(backend, head, currentHead)) {
      throw new Error("Local or remote content changed during recovery review; retry from a fresh diff.");
    }
  };
  if (options.auto && recoveringMerge) throw new Error("Pending merge requires reviewed recovery.");
  if (recoveringMerge) await requireFreshRecovery();
  if (!action && configIdentity !== syncCheckConfigFingerprint(await loadConfig(options.setup)))
    throw new Error("Settings changed during pull review.");
  validateMutation();
  const refreshed = await createSnapshot(config.snapshotIdentity, snapshotOptions);
  if (!sameHashes(fileHashMap(local), fileHashMap(refreshed)))
    throw new Error("Local bytes changed during pull review.");
  if (!sameRemoteHead(backend, head, await backend.readHead(options.signal)))
    throw new Error("Remote changed during pull review.");
  validateMutation();
  if (options.auto) {
    await validateActionBoundary?.();
    if (syncStateFingerprint(await readStateForConfig(config)) !== syncStateFingerprint(state))
      throw new Error("Baseline changed before automatic Pull.");
  }
  const applySessionDir = strict
    ? snapshotOptions.sessionDir
    : await sessionDirForApply(ctx, physical, snapshotOptions);
  checkLiveProtection(ctx, snapshotOptions.sessionDir, reviewedProtectedPaths);
  const targets = await preflightPullTargets(physical, refreshed, reviewedProtectedPaths, {
    ...snapshotOptions,
    sessionDir: applySessionDir,
    reviewedDeletions,
    validateMutation,
  });
  await requireSyncWriter(stage, validateMutation, targets);
  const restorePoint =
    strict || reviewedDeletions.size ? await backupDirectionalSnapshot(local, options.signal) : undefined;
  const backup =
    restorePoint?.backupPath ?? (await backupLocal(config.snapshotIdentity, snapshotOptions, options.signal));
  let mayHaveApplied = false;
  let installed = false;
  try {
    if (!strict && applySessionDir !== (await sessionDirForApply(ctx, physical, snapshotOptions)))
      throw new Error("Pi session storage changed during pull review.");
    if (recoveringMerge) await requireFreshRecovery();
    const currentState = await readStateForConfig(config);
    validateMutation();
    if ((initial || options.auto || !options.yes) && syncStateFingerprint(currentState) !== syncStateFingerprint(state))
      throw new Error("Baseline changed during pull review.");
    requireResolvedDirectionalProgress(currentState, options);
    if (!action && !options.yes) await revalidateCaseCleanup(caseCleanup, physical, snapshotOptions);
    if (initial && !matchesInitialHead(initial, backend, await backend.readHead(options.signal)))
      throw new Error("Remote changed during initial pull; run sync again.");
    validateMutation();
    if (config.scope && applySessionDir !== (await effectiveSessionRoot(ctx, config, options.signal)))
      throw new Error("Pi session storage changed during pull review.");
    validateMutation();
    if (!action && configIdentity !== syncCheckConfigFingerprint(await loadConfig(options.setup)))
      throw new Error("Settings changed during pull review.");
    validateMutation();

    checkLiveProtection(ctx, snapshotOptions.sessionDir, reviewedProtectedPaths);
    const validateApplySettings = async () => {
      await restorePoint?.validate();
      if (configIdentity !== syncCheckConfigFingerprint(await loadConfig(options.setup, options.signal)))
        throw new Error("Settings changed before pull apply.");
      validateMutation();
      if (sizeLimited) checkLiveProtection(ctx, snapshotOptions.sessionDir, reviewedProtectedPaths);
    };
    let verifyLocal = options.auto;
    const applyGuards = directionalApplyGuards({
      ctx,
      config,
      backend,
      state,
      sessionDir: snapshotOptions.sessionDir,
      head,
      protectedPaths: reviewedProtectedPaths,
      signal: options.signal,
      onCommit: strict ? options.onCommit : undefined,
      validateMutation,
      validateSettings: strict
        ? async () => {
            await restorePoint?.validate();
            if (verifyLocal) {
              const current = await createSnapshot(config.snapshotIdentity, snapshotOptions);
              if (!sameHashes(fileHashMap(current), fileHashMap(local)))
                throw new Error("Local bytes changed before automatic Pull; review /sync.");
              verifyLocal = false;
            }
            await validateActionBoundary?.();
          }
        : validateApplySettings,
      strictReview: true,
      effectiveRoot: strict,
    });
    applyGuards.validateMutation();
    if (!strict) options.onCommit?.();
    const lastFileHashes = await applySnapshot(physical, reviewedProtectedPaths, {
      ...snapshotOptions,
      sessionDir: applySessionDir,
      ...applyGuards,
      reviewedDeletions,
      reviewedSessionDir,
      rejectPendingRecovery: options.auto || forceReview,
      onApplyStart: () => {
        mayHaveApplied = true;
      },
      reviewedLocal: local,
      expectedFileHashes: config.localFields?.length
        ? { "settings.json": fileHashMap(local)["settings.json"] ?? null }
        : undefined,
    });
    installed = true;
    validateCommittedOwner();
    await writeStateForConfig(
      config,
      {
        version: VERSION,
        profile: config.snapshotIdentity,
        lastAppliedSnapshot: remote.id,
        lastRemoteRevision: head?.revision,
        lastFileHashes: config.localFields?.length
          ? { ...lastFileHashes, "settings.json": fileHashMap(logical)["settings.json"] }
          : lastFileHashes,
        ...acceptedSelection(config),
        ...(config.localFields !== undefined ? { localFields: config.localFields } : {}),
      },
      logical,
      validateCommittedOwner,
    );
    if (!action && !options.auto) await retireMergeJournal(config);
    await pruneMergeBaselines(config, await readStateForConfig(config), validateCommittedOwner);
    validateCommittedOwner();
  } catch (error) {
    if (options.signal?.aborted && !mayHaveApplied) throw error;
    const outcome = installed ? "applied" : mayHaveApplied ? "unknown" : "not-applied";
    const restore =
      outcome === "not-applied" || error instanceof LocalBackupVerificationError ? "" : localRestoreGuidance(backup);
    const failure = new PullOutcomeError(outcome, [restore, errorMessage(error)].filter(Boolean).join(" "), error);
    if (error instanceof AggregateError) throw new AggregateError(error.errors, failure.message, { cause: failure });
    throw failure;
  }
  if (options.signal?.aborted && !action) return "applied" as const;
  if (!options.signal?.aborted) setSyncStatus(ctx, undefined);
  if (action) {
    notifyDirectionalSuccess(ctx, options, `Pulled snapshot ${remote.id}. ${localRestoreGuidance(backup)}`);
  } else if (!options.silent) {
    ctx.ui.notify(`Pulled ${remote.files.length} files from ${remote.id}. Backup: ${backup}`, "info");
  } else if (options.auto && syncSessionsSelected(config) && snapshotIncludesSessions(remote)) {
    ctx.ui.notify(
      "Pulled Pi sessions after startup selected the current session. Restart Pi or resume a pulled session to use newly synced conversations.",
      "warning",
    );
  }
  if (options.reload) await maybeReload(ctx, options.signal, validateMutation);
  return "applied" as const;
}

function matchesInitialHead(initial: InitialPullEvidence, backend: SyncBackend, current: RemoteHead | undefined) {
  return sameRemoteHead(backend, initial.head, current);
}
