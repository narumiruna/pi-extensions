import type { CommandOptions } from "../commands/command-types.js";
import type { EngineContext } from "../host.js";
import { loadConfigForCheck } from "../settings/config.js";
import { lifecycleActions } from "../settings/lifecycle.js";
import { resolvedSnapshotOptionsForContext } from "../snapshot/session-paths.js";
import { createSnapshot } from "../snapshot/snapshot.js";
import { readStateForConfig } from "../state/sync-state-store.js";
import { authorizeAutomatic } from "./automatic-policy.js";
import type { SyncLoaders } from "./sync-loaders.js";
import { captureMutationOwner } from "./sync-local.js";
import { hasLocalChanges, syncPolicyChanged } from "./sync-state.js";

export async function pushSessionsOnShutdown(
  ctx: EngineContext,
  options: CommandOptions,
  loaders: Pick<SyncLoaders, "operations"> = { operations: () => import("./sync-operations.js") },
) {
  const validate = captureMutationOwner(ctx, options.signal);
  const config = await loadConfigForCheck(undefined, options.signal);
  validate();
  const { onShutdown, legacy } = lifecycleActions(config);
  if (onShutdown !== "push") {
    options.noteDebugOutcome?.("skipped");
    return;
  }
  const refresh = async () => {
    validate();
    const latest = await loadConfigForCheck(undefined, options.signal);
    validate();
    options.background?.validate(latest);
    authorizeAutomatic(ctx, options, latest, "push");
  };
  authorizeAutomatic(ctx, options, config, "push");
  const state = await readStateForConfig(config);
  await refresh();
  if ((!legacy || config.scope || state.scope) && (!state.lastAppliedSnapshot || syncPolicyChanged(state, config))) {
    if (!legacy) throw new Error("Push only requires an accepted baseline and matching content policy. Review /sync.");
    options.noteDebugOutcome?.("blocked");
    return;
  }
  const snapshotOptions = await resolvedSnapshotOptionsForContext(ctx, config, options.signal);
  await refresh();
  const local = await createSnapshot(config.snapshotIdentity, snapshotOptions);
  await refresh();
  if (!hasLocalChanges(local, state, config)) {
    options.noteDebugOutcome?.("skipped");
    return;
  }
  const operations = await loaders.operations();
  await refresh();
  const result = await operations.push(ctx, options, { config, state, local });
  validate();
  if (result === "cancelled") options.noteDebugOutcome?.("cancelled");
}
