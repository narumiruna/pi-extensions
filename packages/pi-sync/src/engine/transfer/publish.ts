import { randomUUID } from "node:crypto";
import {
  type ExpectedRemoteHead,
  type PublishSnapshotOptions,
  type PublishSnapshotResult,
  type SyncBackend,
  SyncBackendConflictError,
} from "../backends/sync-backend.js";
import {
  clearReceipt,
  imageDigest,
  type PublicationReceipt,
  requireNoPendingPublication,
  revisionDigest,
} from "../recovery/publication-recovery.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import type { Snapshot } from "../snapshot/snapshot-types.js";
import { writeJson } from "../state/json-file.js";
import { publicationReceiptPath as receiptPath } from "../state/sync-state-store.js";

export async function publishWithReceipt(
  config: AnySyncConfig,
  backend: SyncBackend,
  snapshot: Snapshot,
  expected: ExpectedRemoteHead,
  options: PublishSnapshotOptions,
  recordCommit?: (result: PublishSnapshotResult) => Promise<void>,
) {
  const file = receiptPath(config);
  let receipt: PublicationReceipt | undefined;
  let dispatched = false;
  try {
    const result = await backend.publishSnapshot(snapshot, expected, {
      ...options,
      prepareCommit: async () => {
        options.signal?.throwIfAborted();
        await requireNoPendingPublication(config);
        const intent: PublicationReceipt = {
          version: 1,
          attempt: randomUUID(),
          snapshotId: snapshot.id,
          digest: imageDigest(snapshot),
          previousRevision: expected.kind === "revision" ? revisionDigest(expected.revision) : null,
        };
        await writeJson(file, intent, { maxBytes: 4096 });
        receipt = intent;
      },
      onCommit: () => {
        options.signal?.throwIfAborted();
        options.onCommit?.();
        dispatched = true;
      },
    });
    await recordCommit?.(result);
    if (receipt) await clearReceipt(file, receipt);
    return result;
  } catch (error) {
    if (
      receipt &&
      (!dispatched ||
        (error instanceof SyncBackendConflictError &&
          error.phase === "before-commit" &&
          !error.candidateMayHaveBeenActive))
    ) {
      await clearReceipt(file, receipt);
    }
    throw error;
  }
}
