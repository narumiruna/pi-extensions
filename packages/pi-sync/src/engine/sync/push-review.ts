import type { RemoteHead, SyncBackend } from "../backends/sync-backend.js";
import type { CommandOptions } from "../commands/command-types.js";
import { type EngineContext, engineHost } from "../host.js";
import { inspectRemoteSelection } from "../policy/selection.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { agentDir } from "../snapshot/session-paths.js";
import { snapshotIncludesSessions } from "../snapshot/snapshot.js";
import type { Snapshot } from "../snapshot/snapshot-types.js";
import { confirmTransferReview, reviewPolicy } from "./review.js";
import { throwIfAborted } from "./signals.js";
import { transferChanges } from "./transfer-changes.js";

export async function confirmPush(
  ctx: EngineContext,
  options: CommandOptions,
  config: AnySyncConfig,
  backend: SyncBackend,
  local: Snapshot,
  upload: Snapshot,
  head: RemoteHead | undefined,
  remote: Snapshot | undefined,
  validateMutation: () => void,
  intent: "normal" | "force" | "refreshed" = "normal",
) {
  validateMutation();
  if (options.yes) return true;
  const localPaths = new Set(local.files.map((file) => file.path));
  const confirmed = await confirmTransferReview(
    ctx,
    {
      kind: "push",
      intent,
      ...reviewPolicy(config),
      destination: backend.destination,
      source: agentDir(),
      fileCount: upload.files.length,
      latest: head?.snapshotId,
      sessions: Boolean(upload.syncSessions),
      includesSessions: snapshotIncludesSessions(upload),
      selectionChanged: Boolean(
        remote && inspectRemoteSelection(config.include, remote, config.exclude, config).kind === "different",
      ),
      skipSecretScan: Boolean(config.skipSecretScan),
      preserved: upload.files.filter((file) => !localPaths.has(file.path)).length,
      changes: transferChanges(remote, upload),
    },
    options.signal,
    validateMutation,
  );
  throwIfAborted(options.signal);
  if (confirmed) return true;
  engineHost().status(ctx, undefined);
  engineHost().notify(ctx, "Push cancelled.", "info");
  return false;
}
