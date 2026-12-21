import { createSyncBackend, type SyncBackendFactory } from "../backends/backend-factory.js";
import {
  expectedRemoteHead,
  type PublishSnapshotResult,
  type SyncBackend,
  SyncBackendConflictError,
} from "../backends/sync-backend.js";
import type { CommandOptions } from "../commands/command-types.js";
import type { EngineContext as ExtensionCommandContext, EngineContext as ExtensionContext } from "../host.js";
import { planPush, requiresPushBaseline } from "../planning/push-plan.js";
import { inspectRemoteSelection } from "../policy/selection.js";
import { readMergeJournal, requireNoMergeJournal, retireMergeJournal } from "../recovery/merge-journal.js";
import { requireNoPendingPublication } from "../recovery/publication-recovery.js";
import { loadConfig, loadConfigForCheck, syncCheckConfigFingerprint } from "../settings/config.js";
import { lifecycleActions } from "../settings/lifecycle.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { portableSnapshot } from "../snapshot/local-fields.js";
import { validatePortableSnapshot } from "../snapshot/portable-snapshot.js";
import { effectiveSessionRoot, resolvedSnapshotOptionsForContext } from "../snapshot/session-paths.js";
import { createSnapshot, filterSnapshotForConfigPolicy, scanSnapshot } from "../snapshot/snapshot.js";
import type { Snapshot } from "../snapshot/snapshot-types.js";
import { pruneMergeBaselines } from "../state/merge-baseline-store.js";
import type { SyncState } from "../state/state-types.js";
import { readStateForConfig, syncStateFingerprint, writeStateForConfig } from "../state/sync-state-store.js";
import { authorizeAutomatic } from "../sync/automatic-policy.js";
import {
  checkpointDirectionalAction,
  foregroundDirectionalAction,
  keepProtectedRemoteSessions,
  notifyDirectionalSuccess,
  remoteRestoreGuidance,
  requireDirectionalSelection,
  validateDirectionalSettings,
} from "../sync/directional-action.js";
import {
  DirectionalDestinationConflict,
  needsDirectionalForce,
  recheckDirectionalReview,
} from "../sync/directional-conflict.js";
import { confirmFieldMigration } from "../sync/field-migration.js";
import { confirmPush } from "../sync/push-review.js";
import {
  readRemoteSnapshotForUpload,
  readSnapshotForHead,
  requireCompatibleRemoteSelection,
  sameRemoteHead,
  snapshotForUpload,
} from "../sync/remote-snapshot.js";
import { throwIfAborted } from "../sync/signals.js";
import { createSyncDecision } from "../sync/sync-decision.js";
import { errorMessage, PublicationStatePersistenceError } from "../sync/sync-errors.js";
import { captureMutationOwner, protectedSessionPaths } from "../sync/sync-local.js";
import {
  acceptedSelection,
  fileHashMap,
  hasLocalChanges,
  remoteChangedSinceState,
  sameHashes,
  snapshotHashesMatchState,
  syncPolicyChanged,
} from "../sync/sync-state.js";
import {
  checkLiveProtection,
  requireResolvedDirectionalProgress,
  validateDirectionalPublication,
} from "../sync/transfer-freshness.js";
import {
  requireTransferSize,
  selectedPublicationImage,
  transferSizeLimitsEnabled,
} from "../sync/transfer-size-limits.js";
import { setSyncStatus } from "../ui/sync-status.js";
import { publishWithReceipt } from "./publish.js";

const VERSION = 1;

interface PushInput {
  config: AnySyncConfig;
  state: SyncState;
  local: Snapshot;
  backend?: SyncBackend;
}

export async function push(
  ctx: ExtensionCommandContext | ExtensionContext,
  options: CommandOptions,
  input?: PushInput,
  factory: SyncBackendFactory = createSyncBackend,
) {
  const validateOwner = captureMutationOwner(ctx, options.signal);
  const validateCommittedOwner = captureMutationOwner(ctx);
  const action = foregroundDirectionalAction(ctx, options);
  if (action && input) throw new Error("Single-action Push must load the bound foreground setup.");
  const config = action
    ? await loadConfigForCheck(undefined, options.signal)
    : (input?.config ?? (await loadConfig(options.setup, options.signal)));
  const validateMutation = () => {
    validateOwner();
    options.background?.validate(config);
    action?.validate(config);
  };
  validateMutation();
  await requireNoPendingPublication(config);
  await requireNoMergeJournal(config, options);
  const state = input?.state ?? (await readStateForConfig(config));
  validateMutation();
  requireResolvedDirectionalProgress(state, options);
  authorizeAutomatic(ctx, options, config, "push");
  const explicitPush = options.auto && !lifecycleActions(config).legacy;
  if (
    requiresPushBaseline({
      auto: options.auto,
      explicitPush,
      agentDirectory: config.scope === "agent-directory",
      previousScope: state.scope !== undefined,
    }) &&
    (options.force || !state.lastAppliedSnapshot || syncPolicyChanged(state, config))
  ) {
    throw new Error("Automatic push requires an accepted baseline with matching content policy.");
  }
  setSyncStatus(ctx, `pushing ${config.setupName}`, { activity: "pushing" });
  const backend = input?.backend ?? (await factory(config));
  if (options.auto && backend.capability === "read-check-write-verify")
    throw new Error("Automatic push requires conditional publication or a lease. Review /sync.");
  validateMutation();
  const snapshotOptions = await resolvedSnapshotOptionsForContext(ctx, config, options.signal);
  if (action) snapshotOptions.sessionDir = await effectiveSessionRoot(ctx, config, options.signal);
  validateMutation();
  const localRaw = input?.local ?? (await createSnapshot(config.snapshotIdentity, snapshotOptions));
  const local = portableSnapshot(localRaw, config.localFields);
  const reviewedProtectedPaths = action ? protectedSessionPaths(ctx, snapshotOptions.sessionDir) : new Set<string>();

  throwIfAborted(options.signal);

  let head = await backend.readHead(options.signal);
  let remoteForUpload =
    (action || explicitPush) && head
      ? await readSnapshotForHead(backend, head, options.signal)
      : await readRemoteSnapshotForUpload(backend, config, head, state, options);
  validateMutation();
  if (
    explicitPush &&
    (!remoteForUpload ||
      inspectRemoteSelection(config.include, remoteForUpload, config.exclude, config).kind !== "same")
  )
    throw new Error("Push only requires an established remote with matching content policy. Review /sync.");
  if (action) requireDirectionalSelection(config, state, localRaw, remoteForUpload, snapshotOptions.sessionDir);
  if (!action && remoteForUpload && !options.force) {
    requireCompatibleRemoteSelection(config, remoteForUpload);
  }
  const plan = planPush({
    directional: Boolean(action),
    explicitPush,
    force: options.force,
    remoteChanged:
      !action &&
      !explicitPush &&
      remoteChangedSinceState(head, state, config, (left, right) => backend.sameRevision(left, right)),
    hasHead: Boolean(head),
  });
  if (plan.kind === "compare") {
    const remoteForConflict = remoteForUpload
      ? filterSnapshotForConfigPolicy(remoteForUpload, config, snapshotOptions)
      : undefined;
    if (!remoteForConflict || !snapshotHashesMatchState(remoteForConflict, state, config)) {
      throw createSyncDecision({
        kind: plan.reason,
        config,
        state,
        local,
        remote: remoteForConflict,
        localChanged: hasLocalChanges(local, state, config),
        remoteChanged: true,
        directMessage: "Remote or sync policy changed since last sync. Run /sync pull first or /sync push --force.",
      });
    }
  }

  if (!remoteForUpload && head && (config.localFields !== undefined || !options.yes))
    remoteForUpload = await readSnapshotForHead(backend, head, options.signal);
  validateMutation();
  if (!(await confirmFieldMigration(ctx, config, state, remoteForUpload, options.force, options.signal))) {
    setSyncStatus(ctx, undefined);
    return "cancelled" as const;
  }
  const configIdentity = syncCheckConfigFingerprint(config);
  const validateSettings = async () => {
    if (action) await validateDirectionalSettings(options, config, validateMutation);
    else if (configIdentity !== syncCheckConfigFingerprint(await loadConfig(options.setup, options.signal)))
      throw new Error("Settings changed during push review.");
    validateMutation();
  };
  const checkUpload = (upload: Snapshot) => {
    if (transferSizeLimitsEnabled(config))
      requireTransferSize(config, selectedPublicationImage(upload, config, snapshotOptions.sessionDir));
  };
  let upload = await snapshotForUpload(backend, config, local, head, remoteForUpload, snapshotOptions);
  if (action) {
    upload = keepProtectedRemoteSessions(
      config,
      upload,
      remoteForUpload,
      snapshotOptions.sessionDir,
      reviewedProtectedPaths,
    );
    validatePortableSnapshot(upload);
  }
  validateMutation();
  checkUpload(upload);
  if (!config.skipSecretScan) {
    const secrets = scanSnapshot(local);
    if (secrets.length > 0) {
      throw new Error(`Refusing to push possible secrets:\n${secrets.map((s) => `- ${s}`).join("\n")}`);
    }
  }

  if (action?.intent) {
    if (!head && state.lastAppliedSnapshot)
      throw new Error("The previously synced remote snapshot is missing. Review sync recovery before publishing.");
    const selected = (snapshot: Snapshot) => filterSnapshotForConfigPolicy(snapshot, config, snapshotOptions);
    const conflict = needsDirectionalForce(
      action.intent,
      config,
      state,
      remoteForUpload && selected(remoteForUpload),
      selected(upload),
      reviewedProtectedPaths,
    );
    if (action.intent === "reject-conflicts" && conflict) {
      setSyncStatus(ctx, undefined);
      throw new DirectionalDestinationConflict();
    }
    if (action.intent === "review-force") {
      if (
        !(await confirmPush(
          ctx,
          options,
          config,
          backend,
          local,
          upload,
          head,
          remoteForUpload,
          validateMutation,
          "Force push?",
        ))
      )
        return "cancelled" as const;
      await validateSettings();
      await recheckDirectionalReview(backend, head, localRaw, snapshotOptions, validateMutation);
    }
  } else if (
    !action &&
    !(await confirmPush(ctx, options, config, backend, local, upload, head, remoteForUpload, validateMutation))
  ) {
    return "cancelled" as const;
  }
  if (action) {
    await checkpointDirectionalAction(options, {
      direction: "push",
      config,
      state,
      local: localRaw,
      remote: remoteForUpload,
      head,
      sessionDir: snapshotOptions.sessionDir,
      protectedPaths: reviewedProtectedPaths,
    });
    validateMutation();
  }

  if (!options.force && !options.yes && !sameRemoteHead(backend, head, await backend.readHead(options.signal)))
    throw new Error("Remote changed during push review; start a fresh review.");
  if (options.force) {
    const refreshedHead = await backend.readHead(options.signal);
    validateMutation();
    if (!sameRemoteHead(backend, head, refreshedHead)) {
      head = refreshedHead;
      remoteForUpload = head ? await readSnapshotForHead(backend, head, options.signal) : undefined;
      validateMutation();
      if (!(await confirmFieldMigration(ctx, config, state, remoteForUpload, options.force, options.signal))) {
        setSyncStatus(ctx, undefined);
        return "cancelled" as const;
      }
      validateMutation();
      upload = await snapshotForUpload(backend, config, local, head, remoteForUpload, snapshotOptions);
      validateMutation();
      checkUpload(upload);
      if (
        !(await confirmPush(
          ctx,
          options,
          config,
          backend,
          local,
          upload,
          head,
          remoteForUpload,
          validateMutation,
          "Remote changed during review. Push the refreshed plan?",
        ))
      ) {
        return "cancelled" as const;
      }
    }
  }

  validateMutation();
  await validateSettings();
  if (
    !action &&
    (options.auto ||
      config.scope === "agent-directory" ||
      !options.yes ||
      config.localFields !== undefined ||
      (await readMergeJournal(config)))
  ) {
    const current = await createSnapshot(config.snapshotIdentity, snapshotOptions);
    if (!sameHashes(fileHashMap(current), fileHashMap(localRaw)))
      throw new Error("Local content changed during push review; retry from current bytes.");
  }
  const currentState = await readStateForConfig(config);
  if ((options.auto || !options.yes) && syncStateFingerprint(currentState) !== syncStateFingerprint(state))
    throw new Error("Baseline changed during push review.");
  requireResolvedDirectionalProgress(currentState, options);
  if (
    config.scope === "agent-directory" &&
    snapshotOptions.sessionDir !== (await effectiveSessionRoot(ctx, config, options.signal))
  )
    throw new Error("Pi session storage changed during push review.");
  validateMutation();
  await validateSettings();
  const validatePublication = async () => {
    if (action && !sameRemoteHead(backend, head, await backend.readHead(options.signal)))
      throw new Error("Remote changed before Push could publish.");
    validateMutation();
    await validateDirectionalPublication(
      ctx,
      config,
      snapshotOptions,
      state,
      fileHashMap(localRaw),
      action
        ? async () => {
            await validateDirectionalSettings(options, config, validateMutation);
            checkLiveProtection(ctx, snapshotOptions.sessionDir, reviewedProtectedPaths);
          }
        : validateSettings,
      "push",
      Boolean(action),
    );
  };
  if (action || options.auto) await validatePublication();
  const accepted = action ? filterSnapshotForConfigPolicy(upload, config, snapshotOptions) : local;
  const restore =
    action && head && remoteForUpload
      ? remoteRestoreGuidance(head, remoteForUpload, config, snapshotOptions.sessionDir)
      : undefined;
  let result: PublishSnapshotResult;
  let startedPublication = false;
  try {
    result = await publishWithReceipt(config, backend, upload, expectedRemoteHead(head), {
      ...(restore ? { preservePreviousHead: true } : {}),
      signal: options.signal,
      onCommit: action
        ? () => {
            options.onCommit?.();
            startedPublication = true;
          }
        : options.onCommit,
      validatePublication,
    });
  } catch (error) {
    if (!action || (!startedPublication && options.signal?.aborted)) throw error;
    const mightCommit =
      startedPublication && !(error instanceof SyncBackendConflictError && error.phase === "before-commit");
    const phase = mightCommit ? "Push publication outcome is not verified." : "Push did not replace the remote head.";
    throw new Error([phase, errorMessage(error), startedPublication ? restore : undefined].filter(Boolean).join(" "), {
      cause: error,
    });
  }
  try {
    await writeStateForConfig(
      config,
      {
        version: VERSION,
        profile: config.snapshotIdentity,
        lastAppliedSnapshot: result.head.snapshotId,
        lastRemoteRevision: result.head.revision,
        lastFileHashes: fileHashMap(accepted),
        ...acceptedSelection(config),
        ...(config.localFields !== undefined ? { localFields: config.localFields } : {}),
      },
      accepted,
      validateCommittedOwner,
    );
  } catch (error) {
    const persistence = new PublicationStatePersistenceError(result.head, error);
    throw restore ? new Error(`${persistence.message} ${restore}`, { cause: persistence }) : persistence;
  }
  try {
    if (!action && !options.auto) await retireMergeJournal(config);
    await pruneMergeBaselines(config, await readStateForConfig(config), validateCommittedOwner);
    validateCommittedOwner();
  } catch (error) {
    if (!action) throw error;
    throw new Error(
      [
        `Remote publication ${result.head.snapshotId} is active, but final bookkeeping failed: ${errorMessage(error)}`,
        restore,
      ]
        .filter(Boolean)
        .join(" "),
      { cause: error },
    );
  }
  if (!options.signal?.aborted) setSyncStatus(ctx, undefined);
  if (options.signal?.aborted && !action) return;
  notifyDirectionalSuccess(
    ctx,
    options,
    [
      `Pushed ${upload.files.length} files from sync setup “${config.setupName}” as ${result.head.snapshotId}.`,
      restore,
      ...result.warnings,
    ]
      .filter(Boolean)
      .join("\n"),
    result.warnings.length > 0,
  );
  return "applied" as const;
}
