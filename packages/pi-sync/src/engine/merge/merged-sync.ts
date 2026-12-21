import { createSyncBackend, type SyncBackendFactory } from "../backends/backend-factory.js";
import { expectedRemoteHead, type SyncBackend, SyncBackendConflictError } from "../backends/sync-backend.js";
import type { CommandOptions } from "../commands/command-types.js";
import type { EngineContext as ExtensionCommandContext, EngineContext as ExtensionContext } from "../host.js";
import { mergeReviewReason, planMerge } from "../planning/merge-plan.js";
import { configuredSnapshotPathMatcher, syncSessionsSelected } from "../policy/directory.js";
import { sameLocalFields } from "../policy/local-fields.js";
import { inspectRemoteSelection } from "../policy/selection.js";
import { loadConfig, syncCheckConfigFingerprint } from "../settings/config.js";
import { lifecycleActions } from "../settings/lifecycle.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { overlayLocalFields, portableSnapshot } from "../snapshot/local-fields.js";
import {
  effectiveSessionRoot,
  requireStableMergeSessionRoot,
  snapshotOptionsForContext,
} from "../snapshot/session-paths.js";
import {
  createSnapshot,
  filterSnapshotForConfigPolicy,
  mergeRemotePreservedFiles,
  observeSnapshot,
  regenerateSnapshotIdentity,
  scanSnapshot,
  snapshotWithObservedInventory,
} from "../snapshot/snapshot.js";
import { hasCurrentMergeBaseline, pruneMergeBaselines, readMergeAncestors } from "../state/merge-baseline-store.js";
import { readStateForConfig, statePathForConfig, syncStateFingerprint } from "../state/sync-state-store.js";
import { AutomaticStop, authorizeAutomatic, requireSyncWriter } from "../sync/agent-policy.js";
import { releaseConflictArtifacts } from "../sync/conflict-artifact-ownership.js";
import {
  type CreatedConflictArtifact,
  conflictGroups,
  readConflictArtifact,
  saveConflictArtifact,
} from "../sync/conflict-artifacts.js";
import { type ConflictResolution, resolveReviewedGroup } from "../sync/conflict-resolution.js";
import { pruneCompletedConflicts } from "../sync/conflict-retention.js";
import { resolveContentConflicts } from "../sync/content-conflicts.js";
import { ContinuousError, TransferSizeError } from "../sync/continuous-errors.js";
import { planFileMerge } from "../sync/file-merge-planner.js";
import { acceptedState, matchesAcceptedState, writeAcceptedState } from "../sync/merge-acceptance.js";
import { applyMergedSnapshot, preflightMergedTargets } from "../sync/merge-apply.js";
import {
  clearMergeJournal,
  type MergeJournal,
  mergeJournalIdentity,
  readMergeJournal,
  sameMergeRecoveryHead,
  writeMergeJournal,
} from "../sync/merge-journal.js";
import { mergeTransferError } from "../sync/merge-transfer-error.js";
import { acceptedMergeFiles, type PartialProgress } from "../sync/partial-progress.js";
import { publishWithReceipt, requireNoPendingPublication } from "../sync/publication-recovery.js";
import {
  formatRemoteSelectionStatus,
  readSnapshotForHead,
  requireCompatibleRemoteSelection,
} from "../sync/remote-snapshot.js";
import { resolveSettingsConflicts } from "../sync/settings-conflicts.js";
import { createStartupTimings, type StartupTimings } from "../sync/startup-timings.js";
import { createSyncDecision } from "../sync/sync-decision.js";
import { backupSnapshot, captureMutationOwner, protectedSessionPaths } from "../sync/sync-local.js";
import { fileHashMap, hasLocalChanges, hasRemoteChanges, sameHashes, syncPolicyChanged } from "../sync/sync-state.js";
import { TEXT_MERGE_WORK_LIMIT } from "../sync/text-merge.js";
import { validateMergeApplyReview, validateMergedPublication } from "../sync/transfer-freshness.js";
import {
  requireTransferSize,
  selectedPublicationImage,
  transferSizeDetails,
  transferSizeLimitsEnabled,
} from "../sync/transfer-size-limits.js";
import { confirmMergeReview } from "../ui/merge-review.js";
import { mergedSyncSummary } from "../ui/merged-sync-summary.js";
import { safeTerminalText } from "../ui/terminal-text.js";

const MAX_ATTEMPTS = 3;

export async function mergeSync(
  ctx: ExtensionContext | ExtensionCommandContext,
  options: CommandOptions,
  factory: SyncBackendFactory = createSyncBackend,
  resolution?: ConflictResolution,
) {
  const timings = options.startupTimings ?? createStartupTimings();
  const sessionOwner = captureMutationOwner(ctx, options.signal);
  const validateOwner = (config?: AnySyncConfig) => {
    sessionOwner();
    options.background?.validate(config);
  };
  const isCurrent = () => {
    try {
      validateOwner();
      return true;
    } catch {
      return false;
    }
  };
  const validateRetryAuthorization = (config: AnySyncConfig) => {
    options.validateAgentRetryPolicy?.(config);
    if (
      options.agentRetryRefusal &&
      (!config.agentMode || options.auto || options.background || !ctx.hasUI || !["tui", "rpc"].includes(ctx.mode))
    )
      throw new Error("Refused-candidate retry requires foreground Autonomous sync in TUI or RPC.");
  };
  const config = await loadConfig(options.setup);
  validateOwner(config);
  validateRetryAuthorization(config);
  authorizeAutomatic(ctx, options, config, "sync");
  if (options.auto && resolution) throw new Error("Resolving conflicts requires manual review.");
  const shutdown = options.automaticAction === "shutdown-sync";
  const configToken = syncCheckConfigFingerprint(config);
  const modelToken = JSON.stringify(ctx.model);
  const sessionRoot =
    config.scope === "agent-directory" || syncSessionsSelected(config)
      ? await effectiveSessionRoot(ctx, config, options.signal)
      : undefined;
  validateOwner();
  const snapshotOptions = {
    ...snapshotOptionsForContext(ctx, config),
    sessionDir: sessionRoot,
    signal: options.signal,
  };
  const validate = () =>
    timings.measure("transfer authorization", async () => {
      validateOwner();
      const latest = await loadConfig(options.setup);
      validateOwner(latest);
      validateRetryAuthorization(latest);
      if (configToken !== syncCheckConfigFingerprint(latest))
        throw new Error("Sync setup or settings changed during transfer; reopen sync.");
      if (sessionRoot !== undefined) {
        const currentRoot = await effectiveSessionRoot(ctx, latest, options.signal);
        validateOwner();
        if (currentRoot !== sessionRoot)
          throw new Error("Session storage root changed during transfer; evidence retained for review.");
      }
      if (config.agentMode && JSON.stringify(ctx.model) !== modelToken)
        throw new Error("Autonomous sync paused: selected model changed during transfer.");
      authorizeAutomatic(ctx, options, latest, "sync");
    });
  const validateFresh = async () => {
    await validate();
    if (shutdown) await requireSyncWriter("write", validateOwner);
  };
  await validateFresh();
  await requireNoPendingPublication(config);
  const pending = await timings.measure("transfer journal read", () => readMergeJournal(config));
  await validate();
  if (pending && options.auto && (shutdown || options.startupRetry || !lifecycleActions(config).legacy))
    throw new AutomaticStop("recovery", "A pending merge requires reviewed recovery. Keep the journal and backup.");
  if (!pending && options.recoveryOnly)
    throw new Error("The pending merge journal changed. No new transfer was attempted.");
  if (pending && options.agentRetryRefusal)
    throw new Error("A pending merge journal requires ordinary Sync now before retrying a refused candidate.");
  const backend = await timings.measure("transfer backend initialization", () => factory(config));
  await validate();
  if (pending) {
    const recovered = await timings.measure("transfer journal recovery", () =>
      completeJournal(
        ctx,
        config,
        backend,
        pending,
        { validate, validateFresh, validateOwner },
        timings,
        options,
        resolution ? undefined : isCurrent,
      ),
    );
    if (!recovered) {
      if ((options.auto || !options.silent) && !options.signal?.aborted)
        ctx.ui.notify(
          "Interrupted candidate is not active; local content and baseline were unchanged. Evidence was reconciled without retrying publication. Run sync again for a fresh plan.",
          "warning",
        );
      return "cancelled" as const;
    }
    if ((options.auto || !options.silent) && !options.signal?.aborted)
      ctx.ui.notify("Recovered the committed merged transfer. Run sync again to inspect newer changes.", "info");
    return "applied" as const;
  }
  if ((options.auto || config.agentMode) && backend.capability === "read-check-write-verify") {
    throw new Error(
      "Automatic transfer requires conditional publication or a lease; this backend supports only read/check/write/verify. Use reviewed manual sync.",
    );
  }
  const textBudget = { remaining: TEXT_MERGE_WORK_LIMIT };
  const createdArtifacts: CreatedConflictArtifact[] = [];
  const ownedStatePath = statePathForConfig(config);
  try {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      await validate();
      const state = await timings.measure("transfer state read", () => readStateForConfig(config));
      if (state.unresolved?.length && (!config.partialSync || options.auto))
        throw new Error(
          "Partial progress remains unresolved; re-enable partial sync or review an explicit force direction.",
        );
      const localRaw = await timings.measure("transfer local snapshot", () =>
        createSnapshot(config.snapshotIdentity, snapshotOptions),
      );
      const local = portableSnapshot(localRaw, config.localFields);
      if (!sameLocalFields(state.localFields, config.localFields))
        throw new Error("Local-field rules changed; review and confirm a directional migration first.");
      const head = await timings.measure("transfer remote head", () => backend.readHead(options.signal));
      await validate();
      if (
        options.auto &&
        !resolution &&
        !config.partialSync &&
        head &&
        state.lastAppliedSnapshot &&
        state.lastRemoteRevision &&
        !state.unresolved?.length &&
        head.snapshotId === state.lastAppliedSnapshot &&
        backend.sameRevision(head.revision, state.lastRemoteRevision) &&
        inspectRemoteSelection(config.include, { selection: head.selection, files: [] }, config.exclude, config)
          .kind === "same" &&
        matchesAcceptedState(state, config, head, local)
      ) {
        const unchanged = await timings.measure("transfer unchanged verification", async () => {
          if (!(await hasCurrentMergeBaseline(config, local, state))) return false;
          await validate();
          const currentLocal = await timings.measure("transfer local snapshot", () => observeSnapshot(snapshotOptions));
          await validate();
          const currentState = await timings.measure("transfer state read", () => readStateForConfig(config));
          await validate();
          return (
            sameHashes(fileHashMap(currentLocal), fileHashMap(localRaw)) &&
            syncStateFingerprint(currentState) === syncStateFingerprint(state)
          );
        });
        await validate();
        if (unchanged) {
          timings.markUnchanged();
          return "applied" as const;
        }
      }
      const rawRemote = head
        ? await timings.measure("transfer snapshot download", () => readSnapshotForHead(backend, head, options.signal))
        : undefined;
      await validate();
      if (rawRemote) {
        requireCompatibleRemoteSelection(config, rawRemote);
        const files = [...local.files, ...rawRemote.files];
        if (
          files.length > 16_384 ||
          files.reduce((bytes, file) => bytes + file.contentBase64.length * 0.75, 0) > 64 * 1024 * 1024
        ) {
          const message =
            "Merged transfer exceeds the 64 MiB / 16,384 input-file bound; review an explicit push or pull instead.";
          if (!transferSizeLimitsEnabled(config)) throw new Error(message);
          let details: string | undefined;
          try {
            const projected = portableSnapshot(
              filterSnapshotForConfigPolicy(rawRemote, config, { sessionDir: sessionRoot }),
              rawRemote.localFields,
            );
            details = transferSizeDetails(config, [
              { side: "Local input", files: local.files },
              { side: "Remote input", files: projected.files },
            ]);
          } catch {
            throw new ContinuousError("unsafe", message);
          }
          if (details) throw new TransferSizeError(`${message} ${details}`);
          throw new ContinuousError("unsafe", message);
        }
      }
      const remote = rawRemote
        ? portableSnapshot(
            filterSnapshotForConfigPolicy(rawRemote, config, { sessionDir: sessionRoot }),
            rawRemote.localFields,
          )
        : undefined;
      if (rawRemote) {
        const validation = await timings.measure("transfer merge planning", () =>
          planFileMerge({
            baseline: state.lastFileHashes,
            local: local.files,
            remote: rawRemote.files,
            selectionCompatible: true,
          }),
        );
        await validate();
        const managedPaths = new Set([
          ...Object.keys(state.lastFileHashes),
          ...[...local.files, ...(remote?.files ?? [])].map((file) => file.path),
        ]);
        if (
          validation.kind === "planned" &&
          validation.conflicts.some(
            (item) => item.reason === "path-collision" && (!config.partialSync || !managedPaths.has(item.path)),
          )
        )
          throw new Error("Remote snapshot contains path collisions; review a directional recovery before merging.");
      }
      const review = (
        message: string,
        kind: "both-changed" | "remote-empty" | "remote-or-policy-changed" = "both-changed",
      ) =>
        createSyncDecision({
          kind,
          config,
          state,
          local,
          remote,
          localChanged: hasLocalChanges(local, state, config),
          remoteChanged: remote ? hasRemoteChanges(remote, state, config) : Boolean(state.lastAppliedSnapshot),
          directMessage: message,
        });
      if (!state.lastAppliedSnapshot) throw review("Choose the initial source before enabling automatic transfer.");
      if (syncPolicyChanged(state, config))
        throw review("Included content changed; review the selection before merging.", "remote-or-policy-changed");
      if (!head || !remote || !rawRemote)
        throw review("The established remote is missing; choose an explicit recovery direction.", "remote-empty");
      const selectionState = inspectRemoteSelection(config.include, rawRemote, config.exclude, config);
      const selectionCompatible = selectionState.kind === "same";
      let plan = await timings.measure("transfer merge planning", () =>
        planFileMerge({
          baseline: state.lastFileHashes,
          local: local.files,
          remote: remote.files,
          selectionCompatible,
          protectedPaths: protectedSessionPaths(ctx, sessionRoot),
        }),
      );
      await validate();
      let resolved = { plan, fields: [] as string[] };
      if (config.mergeSettings || config.agentMode) {
        try {
          resolved = await timings.measure("transfer settings merge", () =>
            resolveSettingsConflicts(config, state, local, remote, plan),
          );
        } catch (error) {
          if (!config.partialSync) throw error;
        }
      }
      await validate();
      plan = await timings.measure("transfer content merge", () =>
        resolveContentConflicts(config, state, local, remote, resolved.plan, protectedSessionPaths(ctx, sessionRoot), {
          textBudget,
          signal: options.signal,
        }),
      );
      await validate();
      if (resolution) {
        plan = await resolveReviewedGroup(
          config,
          backend,
          state,
          local,
          remote,
          head,
          plan,
          resolution,
          protectedSessionPaths(ctx, sessionRoot),
        );
        await validate();
      }
      if (config.agentMode && !resolution && !options.auto) {
        const { resolveAgentPlan } = await import("../sync/agent-plan.js");
        await validate();
        plan = await resolveAgentPlan(
          ctx,
          options,
          config,
          backend,
          state,
          local,
          localRaw,
          remote,
          head,
          plan,
          snapshotOptions,
          validateFresh,
        );
        await validate();
        if (plan.kind !== "planned" || (plan.conflicts.length && !config.partialSync))
          throw new ContinuousError(
            "unsafe",
            "Autonomous sync paused: unsupported or refused conflict groups remain; no transfer was performed.",
          );
      }
      const reviewReason = mergeReviewReason({
        planned: plan.kind === "planned",
        hasConflicts: plan.kind === "planned" && plan.conflicts.length > 0,
        partialSync: Boolean(config.partialSync),
        auto: options.auto,
        selectionCompatible,
      });
      if (reviewReason) {
        const decision = review(
          selectionCompatible
            ? `Conflicting or protected paths require review; no merged transfer was performed. If you need both versions, combine the edits manually before retrying. In /sync, Push replaces remote changes and Pull replaces local changes.${resolved.fields.length ? ` Settings fields: ${resolved.fields.map(safeTerminalText).join(", ")}` : ""}`
            : "Remote selection metadata is unavailable; review the included content and choose an explicit direction before merging.",
          reviewReason,
        );
        if (!selectionCompatible)
          decision.decision.review += `\n\n${formatRemoteSelectionStatus(selectionState)}\nAn explicit direction adopts this setup's included-content policy; no automatic merge was performed.`;
        throw decision;
      }
      if (plan.kind !== "planned") throw new Error("Cannot partition an unverified merge plan.");
      const groups = conflictGroups(plan, config);
      const withheld = new Set(groups.flatMap((group) => group.paths));
      const persistProgress = async (): Promise<PartialProgress | undefined> => {
        if (!groups.length) return;
        let ancestors: import("../snapshot/snapshot-types.js").SnapshotFile[] = [];
        try {
          const configured = configuredSnapshotPathMatcher(config);
          ancestors = ((await readMergeAncestors(config, state)) ?? []).filter(
            (file) => withheld.has(file.path) && configured(file.path),
          );
        } catch {}
        await validate();
        const previousArtifacts = new Map<
          string,
          {
            artifact: Awaited<ReturnType<typeof readConflictArtifact>>;
            local: ReturnType<typeof fileHashMap>;
            remote: ReturnType<typeof fileHashMap>;
          }
        >();
        for (const token of new Set(state.unresolved?.map((group) => group.artifact) ?? [])) {
          try {
            const artifact = await readConflictArtifact(config, backend.identity, token);
            previousArtifacts.set(token, {
              artifact,
              local: fileHashMap(artifact.local),
              remote: fileHashMap(artifact.remote),
            });
          } catch {}
          await validate();
        }
        const localHashes = fileHashMap(local);
        const remoteHashes = fileHashMap(remote);
        const previousGroups = new Map(state.unresolved?.map((item) => [JSON.stringify(item.paths), item]));
        const pending = groups.map((group) => {
          const previous = previousGroups.get(JSON.stringify(group.paths));
          const original = previous ? previousArtifacts.get(previous.artifact) : undefined;
          if (!original || !previous) return { group };
          return group.paths.every(
            (filePath) =>
              localHashes[filePath] === original.local[filePath] &&
              remoteHashes[filePath] === original.remote[filePath] &&
              state.lastFileHashes[filePath] === original.artifact.state.lastFileHashes[filePath],
          )
            ? { group, artifact: previous.artifact }
            : { group };
        });
        let artifact: string | undefined;
        const newGroups = pending.filter((item) => !item.artifact).map((item) => item.group);
        const newPaths = new Set(newGroups.flatMap((group) => group.paths));
        if (newGroups.length)
          artifact = await saveConflictArtifact(
            config,
            backend.identity,
            {
              state,
              local: { ...local, files: local.files.filter((file) => newPaths.has(file.path)) },
              remote: { ...remote, files: remote.files.filter((file) => newPaths.has(file.path)) },
              ancestors: ancestors.filter((file) => newPaths.has(file.path)),
              groups: newGroups,
              observed: { snapshotId: head.snapshotId, revision: head.revision },
            },
            captureMutationOwner(ctx, options.signal),
            (created) => createdArtifacts.push(created),
          );
        await validate();
        return {
          previous: state,
          groups: pending.map((item) => ({ paths: item.group.paths, artifact: item.artifact ?? artifact ?? "" })),
        };
      };
      let progress: PartialProgress | undefined;
      const accepted = regenerateSnapshotIdentity({
        ...local,
        files: acceptedMergeFiles(plan.decisions, local.files, withheld),
      });
      const after = overlayLocalFields(accepted, localRaw, config.localFields);
      if (sessionRoot !== undefined) requireStableMergeSessionRoot(localRaw, after, config.scope);
      const publication = regenerateSnapshotIdentity({
        ...accepted,
        version: config.partialSync && accepted.version < 3 ? 3 : accepted.version,
        files: [
          ...accepted.files.filter((file) => !withheld.has(file.path)),
          ...remote.files.filter((file) => withheld.has(file.path)),
        ],
      });
      const publicationChanged = !sameHashes(fileHashMap(publication), fileHashMap(remote));
      const upload = mergeRemotePreservedFiles(publication, rawRemote, config, { sessionDir: sessionRoot });
      const transfer = planMerge({
        publicationChanged,
        localChanged: !sameHashes(fileHashMap(localRaw), fileHashMap(after)),
        partialSync: Boolean(config.partialSync),
        remoteVersion: rawRemote.version,
      });
      if (transfer.kind === "accept") {
        const beforeEvidence = await timings.measure("transfer remote head", () => backend.readHead(options.signal));
        await validate();
        if (!beforeEvidence || !backend.sameRevision(beforeEvidence.revision, head.revision))
          throw new ContinuousError(
            "stale",
            "Remote changed before baseline acceptance; retry from a fresh observation.",
          );
        progress = await persistProgress();
        await validate();
        const currentLocal = await timings.measure("transfer local snapshot", () => observeSnapshot(snapshotOptions));
        await validate();
        if (
          !sameHashes(fileHashMap(currentLocal), fileHashMap(localRaw)) ||
          syncStateFingerprint(await timings.measure("transfer state read", () => readStateForConfig(config))) !==
            syncStateFingerprint(state)
        )
          throw new ContinuousError(
            "stale",
            "Local content or baseline changed before baseline acceptance; retry from a fresh observation.",
          );
        await validate();
        const currentHead = await timings.measure("transfer remote head", () => backend.readHead(options.signal));
        await validate();
        if (!currentHead || !backend.sameRevision(currentHead.revision, head.revision))
          throw new ContinuousError(
            "stale",
            "Remote changed before baseline acceptance; retry from a fresh observation.",
          );
        await options.agentAcceptance?.commitCandidate?.();
        await validate();
        await timings.measure("transfer baseline write", () =>
          writeAcceptedState(config, head, accepted, validateFresh, progress),
        );
        await timings.measure("transfer cleanup", () =>
          pruneMergeBaselines(
            config,
            acceptedState(config, head, accepted, progress),
            captureMutationOwner(ctx, options.signal),
          ),
        );
        await validate();
        await timings.measure("transfer cleanup", () =>
          pruneCompletedConflicts(
            config,
            backend.identity,
            acceptedState(config, head, accepted, progress),
            accepted,
            remote,
            captureMutationOwner(ctx, options.signal),
          ),
        );
        await validate();
        if (!options.silent)
          ctx.ui.notify(
            progress
              ? `No independent transfer required; ${groups.length} conflict groups remain withheld. Review /sync conflicts.`
              : "Pi Sync is already up to date.",
            progress ? "warning" : "info",
          );
        return "applied" as const;
      }
      const { publish, apply } = transfer;
      if (transferSizeLimitsEnabled(config))
        requireTransferSize(
          config,
          ...(apply ? [{ side: "Local" as const, files: accepted.files }] : []),
          ...(publish ? [selectedPublicationImage(upload, config, sessionRoot)] : []),
        );
      const stage = !options.auto ? "manual" : shutdown || attempt > 0 ? "write" : "startup-preflight";
      const targets = await timings.measure("transfer preflight", () =>
        preflightMergedTargets(localRaw, after, snapshotOptions, [
          ...(ctx.protectedSessionFiles ?? []),
          ...[ctx.sessionManager.getSessionFile?.()].filter((file): file is string => Boolean(file)),
        ]),
      );
      await validate();
      if (!config.skipSecretScan && scanSnapshot(upload).length)
        throw new ContinuousError(
          "unsafe",
          "Refusing to merge possible secrets. Review managed content before syncing.",
        );
      if (!options.yes && !config.agentMode) {
        if (apply) await requireSyncWriter("manual", validateOwner, targets);
        const summary = mergedSyncSummary({
          setupName: config.setupName,
          destination: backend.destination,
          localBefore: localRaw,
          localAfter: after,
          remoteBefore: rawRemote,
          remoteAfter: upload,
          publish,
          sessions: syncSessionsSelected(config),
          groups,
          decisions: plan.decisions,
          capability: backend.capability,
        });
        if (
          !(await confirmMergeReview(
            ctx,
            summary.title,
            summary.content,
            options.signal,
            isCurrent,
            summary.confirmationLabel,
            summary.lines,
          ))
        )
          return "cancelled" as const;
      }
      await validate();
      const refreshObservation = await timings.measure("transfer local snapshot", () =>
        observeSnapshot(snapshotOptions),
      );
      validateOwner();
      const refreshed = snapshotWithObservedInventory(localRaw, refreshObservation);
      if (!refreshed)
        throw new ContinuousError("stale", "Local content changed during review; no merged transfer was performed.");
      if (
        syncStateFingerprint(await timings.measure("transfer state read", () => readStateForConfig(config))) !==
        syncStateFingerprint(state)
      )
        throw new ContinuousError("stale", "Sync baseline changed during review; retry from a fresh observation.");
      await validate();
      const refreshedHead = await timings.measure("transfer remote head", () => backend.readHead(options.signal));
      await validate();
      if (!sameMergeRecoveryHead(backend, refreshedHead, head))
        throw new ContinuousError("stale", "Remote changed during review; no merged transfer was performed.");
      if (apply) await requireSyncWriter(stage, validateOwner, targets);
      await options.agentAcceptance?.commitCandidate?.();
      await validateFresh();
      progress = await persistProgress();
      await validate();
      const backup = await timings.measure("transfer backup", () =>
        backupSnapshot(regenerateSnapshotIdentity(refreshed), options.signal),
      );
      await validateFresh();
      const journal: MergeJournal = {
        version: 1,
        identity: mergeJournalIdentity(config, backend.identity),
        before: localRaw,
        after,
        accepted,
        ...(progress ? { progress } : {}),
        upload: publish ? upload : rawRemote,
        expectedHead: head,
        backup,
        stateIdentity: syncStateFingerprint(state),
        ...(sessionRoot !== undefined ? { sessionRoot } : {}),
        ...(publish ? { publicationTracked: true } : { committedHead: head, applyOnly: true }),
      };
      await timings.measure("transfer journal write", () => writeMergeJournal(config, journal));
      const atCommitState = syncStateFingerprint(
        await timings.measure("transfer state read", () => readStateForConfig(config)),
      );
      await validate();
      const commitObservation = await timings.measure("transfer local snapshot", () =>
        observeSnapshot(snapshotOptions),
      );
      await validate();
      const atCommit = snapshotWithObservedInventory(refreshed, commitObservation);
      if (!atCommit || atCommitState !== journal.stateIdentity) {
        await validateFresh();
        await clearMergeJournal(config);
        throw new ContinuousError(
          "stale",
          "Local content or baseline changed before publication; candidate retired without transfer. Review a fresh sync.",
        );
      }
      try {
        await timings.measure("transfer preflight", () =>
          preflightMergedTargets(atCommit, after, snapshotOptions, [
            ...(ctx.protectedSessionFiles ?? []),
            ...[ctx.sessionManager.getSessionFile?.()].filter((file): file is string => Boolean(file)),
          ]),
        );
        if (apply) await requireSyncWriter(options.auto ? "write" : "manual", validateOwner, targets);
      } catch (error) {
        await validateFresh();
        await clearMergeJournal(config);
        throw error;
      }
      await validateFresh();
      try {
        if (publish) {
          await timings.measure("transfer remote publication", () =>
            publishWithReceipt(
              config,
              backend,
              upload,
              expectedRemoteHead(head),
              {
                signal: options.signal,
                onCommit: options.onCommit,
                validatePublication: async () => {
                  await validateMergedPublication(
                    ctx,
                    config,
                    snapshotOptions,
                    localRaw,
                    after,
                    journal.stateIdentity,
                    validateFresh,
                  );
                  if (apply) await requireSyncWriter(options.auto ? "write" : "manual", validateOwner, targets);
                },
              },
              async (result) => {
                journal.committedHead = result.head;
                journal.warnings = result.warnings;
                await timings.measure("transfer journal write", () => writeMergeJournal(config, journal));
              },
            ),
          );
        } else options.onCommit?.();
      } catch (error) {
        if (
          error instanceof SyncBackendConflictError &&
          error.phase === "before-commit" &&
          !error.candidateMayHaveBeenActive
        ) {
          await validateFresh();
          await clearMergeJournal(config);
          if (options.auto) throw new Error("Remote changed before commit. Review /sync.", { cause: error });
          if (attempt + 1 < MAX_ATTEMPTS) continue;
          throw new Error("Remote changed before commit in all three attempts; retry later.", { cause: error });
        }
        throw mergeTransferError(error, config.backend);
      }
      const completed = await timings.measure("transfer journal recovery", () =>
        completeJournal(ctx, config, backend, journal, { validate, validateFresh, validateOwner }, timings, options),
      );
      if (!completed) {
        if (!options.signal?.aborted && (options.auto || !options.silent))
          ctx.ui.notify(
            "Remote changed before local apply; candidate retired without transfer. Run sync again.",
            "warning",
          );
        return "cancelled" as const;
      }
      if (!options.signal?.aborted && (options.auto || !options.silent))
        ctx.ui.notify(
          [
            `Synced independent changes for “${safeTerminalText(config.setupName)}”. ${apply ? "Local files changed; reload or restart Pi when ready to use changed resources." : "Remote updated."} No automatic reload.`,
            ...(progress
              ? [
                  `Partial progress: ${groups.length} dependency groups remain unresolved; neither side's withheld versions or baseline hashes were replaced. Review /sync conflicts.`,
                ]
              : []),
            ...(journal.warnings ?? []).map(safeTerminalText),
          ].join("\n"),
          progress || journal.warnings?.length ? "warning" : "info",
        );
      return "applied" as const;
    }
  } finally {
    await timings.measure("transfer cleanup", () => releaseConflictArtifacts(config, ownedStatePath, createdArtifacts));
  }
}

async function completeJournal(
  ctx: ExtensionContext | ExtensionCommandContext,
  config: AnySyncConfig,
  backend: SyncBackend,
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
