import type { EngineContext as ExtensionContext } from "../host.js";
import { sameLocalFields } from "../policy/local-fields.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import type { Snapshot } from "../snapshot/snapshot-types.js";
import type { SyncState } from "../state/state-types.js";
import { confirmTransferReview } from "./review.js";
import { captureMutationOwner } from "./sync-local.js";

export async function confirmFieldMigration(
  ctx: ExtensionContext,
  config: AnySyncConfig,
  state: SyncState,
  remote: Snapshot | undefined,
  force: boolean,
  signal?: AbortSignal,
) {
  if (remote?.localFields !== undefined && config.localFields === undefined)
    throw new Error(
      "Portable snapshots require settings version 4 and explicit localFields rules on this machine; older policy must not replace local-only values.",
    );
  const changed =
    (Boolean(state.lastAppliedSnapshot) && !sameLocalFields(state.localFields, config.localFields)) ||
    (remote !== undefined && !sameLocalFields(remote.localFields, config.localFields));
  if (!changed) return true;
  if (!force)
    throw new Error(
      "Local-field policy changed; review an explicit push --force or pull --force migration. Old remote history is not erased.",
    );
  const validate = captureMutationOwner(ctx, signal);
  if (!ctx.hasUI) throw new Error("Local-field migration requires observable TUI/RPC confirmation.");
  return confirmTransferReview(
    ctx,
    { kind: "field-migration", fields: [...(config.localFields ?? [])] },
    signal,
    validate,
  );
}
