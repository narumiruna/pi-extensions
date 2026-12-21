import type { SyncBackendFactory } from "../backends/backend-factory.js";
import type { CommandOptions } from "../commands/command-types.js";
import {
  type EngineContext as ExtensionCommandContext,
  type EngineContext as ExtensionContext,
  engineHost,
} from "../host.js";
import { planInitialComparison, planInitialSync } from "../planning/initial-sync-plan.js";
import { loadConfig, syncCheckConfigFingerprint } from "../settings/config.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { portableSnapshot } from "../snapshot/local-fields.js";
import { effectiveSessionRoot, resolvedSnapshotOptionsForContext } from "../snapshot/session-paths.js";
import { createSnapshot } from "../snapshot/snapshot.js";
import type { Snapshot } from "../snapshot/snapshot-types.js";
import { pruneMergeBaselines } from "../state/merge-baseline-store.js";
import type { SyncState } from "../state/state-types.js";
import { readStateForConfig, syncStateFingerprint, writeStateForConfig } from "../state/sync-state-store.js";
import { readRemoteSnapshot, requireCompatibleRemoteSelection, sameRemoteHead } from "../sync/remote-snapshot.js";
import { throwIfAborted } from "../sync/signals.js";
import { createSyncDecision } from "../sync/sync-decision.js";
import { protectedSessionPaths } from "../sync/sync-local.js";
import {
  acceptedSelection,
  canPullRemoteSessionsOnFirstSync,
  canPullRemoteSettingsOnFirstSync,
  fileHashMap,
  hasLocalChanges,
  hasRemoteChanges,
  sameHashes,
  shouldRefreshSyncedState,
  snapshotsMatch,
} from "../sync/sync-state.js";
import { pull } from "./pull.js";
import { push } from "./push.js";

const VERSION = 1;

export async function initialSync(
  ctx: ExtensionCommandContext | ExtensionContext,
  options: CommandOptions,
  config: AnySyncConfig,
  state: SyncState,
  factory: SyncBackendFactory,
  validateMutation: () => void,
): Promise<undefined> {
  const backend = await factory(config);
  const snapshotOptions = await resolvedSnapshotOptionsForContext(ctx, config, options.signal);
  validateMutation();
  const local = await createSnapshot(config.snapshotIdentity, snapshotOptions);
  throwIfAborted(options.signal);
  const { head, snapshot: remote } = await readRemoteSnapshot(backend, config, options.signal, snapshotOptions);
  throwIfAborted(options.signal);
  const localChanged = hasLocalChanges(local, state, config);
  const remoteChanged = remote
    ? hasRemoteChanges(remote, state, config, protectedSessionPaths(ctx, snapshotOptions.sessionDir))
    : false;

  const portableLocal = portableSnapshot(local, config.localFields);
  const configIdentity = syncCheckConfigFingerprint(config);
  const pullInitialSource = () => {
    validateMutation();
    return pull(ctx, options, factory, {
      configIdentity,
      stateIdentity: syncStateFingerprint(state),
      sessionDir: snapshotOptions.sessionDir,
      localHashes: fileHashMap(local),
      head,
    });
  };
  const acceptMatchingState = async (snapshot: Snapshot) => {
    requireCompatibleRemoteSelection(config, snapshot);
    if (config.scope === "agent-directory") {
      const current = await createSnapshot(config.snapshotIdentity, snapshotOptions);
      const currentState = await readStateForConfig(config);
      const currentHead = await backend.readHead(options.signal);
      if (
        !sameHashes(fileHashMap(current), fileHashMap(local)) ||
        syncStateFingerprint(currentState) !== syncStateFingerprint(state) ||
        !sameRemoteHead(backend, head, currentHead)
      )
        throw new Error("Initial source changed before baseline acceptance; run sync again.");
      if (
        snapshotOptions.sessionDir !== (await effectiveSessionRoot(ctx, config, options.signal)) ||
        configIdentity !== syncCheckConfigFingerprint(await loadConfig(options.setup))
      )
        throw new Error("Settings or Pi session storage changed before baseline acceptance; run sync again.");
      validateMutation();
    }
    const accepted = portableSnapshot(snapshot, config.localFields);
    await writeStateForConfig(
      config,
      {
        version: VERSION,
        profile: config.snapshotIdentity,
        lastAppliedSnapshot: snapshot.id,
        lastRemoteRevision: head?.revision,
        lastFileHashes: fileHashMap(accepted),
        ...acceptedSelection(config),
        ...(config.localFields !== undefined ? { localFields: config.localFields } : {}),
      },
      accepted,
      validateMutation,
    );
    await pruneMergeBaselines(config, await readStateForConfig(config), validateMutation);
    validateMutation();
  };
  if (remote && remote.files.length > 0 && local.files.length > 0) {
    requireCompatibleRemoteSelection(config, remote);
    const portableRemote = portableSnapshot(remote, config.localFields);
    const settingsCompatible = canPullRemoteSettingsOnFirstSync(portableLocal, portableRemote);
    const hashesMatch = settingsCompatible && sameHashes(fileHashMap(portableLocal), fileHashMap(portableRemote));
    const comparison = planInitialComparison({
      settingsCompatible,
      hashesMatch,
      sessionsCompatible:
        settingsCompatible && !hashesMatch && canPullRemoteSessionsOnFirstSync(portableLocal, portableRemote),
    });
    if (comparison.kind === "review") {
      throw createSyncDecision({
        kind: comparison.reason,
        config,
        state,
        local,
        remote,
        localChanged: true,
        remoteChanged: true,
        directMessage:
          comparison.reason === "first-sync-settings-diverged"
            ? "Remote settings exist and this machine has different local Pi settings. Run /sync diff, then manually choose /sync pull or /sync push."
            : "Remote settings match, but local and remote Pi sessions differ. Run /sync diff, then manually choose /sync pull or /sync push.",
      });
    }
    if (comparison.kind === "pull") {
      if ((await pullInitialSource()) === "cancelled") options.noteDebugOutcome?.("cancelled");
      return;
    }
    await acceptMatchingState(remote);
    if (!options.silent)
      engineHost().notify(ctx, "pi-sync state initialized; local settings already match remote.", "info");
    return;
  }
  const plan = planInitialSync({
    localChanged,
    remoteChanged,
    remote,
    matchingSnapshots: Boolean(
      localChanged &&
        remoteChanged &&
        remote &&
        snapshotsMatch(portableLocal, portableSnapshot(remote, remote.localFields)),
    ),
  });
  if (plan.kind === "accept") {
    requireCompatibleRemoteSelection(config, plan.remote);
    await acceptMatchingState(plan.remote);
    if (!options.silent) engineHost().notify(ctx, "pi-sync is already up to date.", "info");
    return;
  }
  if (plan.kind === "pull") {
    if ((await pullInitialSource()) === "cancelled") options.noteDebugOutcome?.("cancelled");
    return;
  }
  if (plan.kind === "push") {
    if ((await push(ctx, options, { config, state, local, backend }, factory)) === "cancelled")
      options.noteDebugOutcome?.("cancelled");
    return;
  }
  if (shouldRefreshSyncedState(plan.remote, head, state, config, (left, right) => backend.sameRevision(left, right))) {
    await acceptMatchingState(plan.remote);
  } else options.noteDebugOutcome?.("skipped");
  if (!options.silent) engineHost().notify(ctx, "pi-sync is already up to date.", "info");
}
