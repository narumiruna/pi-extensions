import { createSyncBackend, type SyncBackendFactory } from "../backends/backend-factory.js";
import type { CommandOptions } from "../commands/command-types.js";
import { type EngineContext as ExtensionContext, engineHost } from "../host.js";
import { mergeSync } from "../merge/merged-sync.js";
import { loadConfig, syncCheckConfigFingerprint } from "../settings/config.js";
import { reviewOutsideLock } from "../state/lock.js";
import { readStateForConfig, syncStateFingerprint } from "../state/sync-state-store.js";
import { conflictArtifactFingerprint, readConflictArtifact } from "./conflict-artifacts.js";
import { conflictPreview } from "./conflict-preview.js";
import { confirmReview, currentOwner } from "./review.js";
import { captureMutationOwner } from "./sync-local.js";
export async function showConflicts(
  ctx: ExtensionContext,
  options: CommandOptions,
  factory: SyncBackendFactory = createSyncBackend,
) {
  const validate = captureMutationOwner(ctx, options.signal);
  const config = await loadConfig(options.setup);
  validate();
  const state = await readStateForConfig(config);
  validate();
  if (!state.unresolved?.length || !ctx.hasUI || options.auto) {
    engineHost().operationNotice(ctx, { kind: "conflicts", remaining: state.unresolved?.length ?? 0 });
    return;
  }
  const backend = await factory(config);
  validate();
  const unresolved = state.unresolved;
  const groups = unresolved.map(({ paths }) => ({ count: paths.length, paths: paths.slice(0, 3) }));
  const reference = await reviewOutsideLock(async () => {
    const index = await engineHost().chooseConflict(ctx, groups, options.signal, validate);
    return index !== undefined && Number.isInteger(index) && index >= 0 && index < unresolved.length
      ? unresolved[index]
      : undefined;
  });
  validate();
  if (!reference) return;
  const artifact = await readConflictArtifact(config, backend.identity, reference.artifact);
  validate();
  const groupIndex = artifact.groups.findIndex(
    (group) => JSON.stringify(group.paths) === JSON.stringify(reference.paths),
  );
  if (groupIndex < 0) throw new Error("Conflict reference is stale; refresh sync.");
  const body = conflictPreview(artifact, reference.paths, backend.destination);
  if (!(await confirmReview(ctx, { kind: "conflict", content: body }, options.signal, currentOwner(validate)))) return;
  validate();
  const decision = await reviewOutsideLock(async () => {
    const source = await engineHost().resolveConflict(ctx, options.signal, validate);
    return source === "local" || source === "remote" ? source : undefined;
  });
  validate();
  if (!decision) return;
  if (syncCheckConfigFingerprint(config) !== syncCheckConfigFingerprint(await loadConfig(options.setup)))
    throw new Error("Settings changed during conflict review.");
  validate();
  await mergeSync(ctx, { ...options, yes: false, auto: false }, factory, {
    token: reference.artifact,
    group: groupIndex,
    source: decision,
    stateIdentity: syncStateFingerprint(state),
    artifactIdentity: conflictArtifactFingerprint(artifact),
  });
  validate();
}
