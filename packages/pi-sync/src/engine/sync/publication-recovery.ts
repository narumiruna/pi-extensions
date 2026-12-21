import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  type ExpectedRemoteHead,
  type PublishSnapshotOptions,
  type PublishSnapshotResult,
  type SyncBackend,
  SyncBackendConflictError,
} from "../backends/sync-backend.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import type { Snapshot } from "../snapshot/snapshot-types.js";
import { readJsonIfExists, syncDirectory, writeJson } from "../state/json-file.js";
import { PENDING_PUBLICATION, publicationReceiptPath as receiptPath } from "../state/sync-state-store.js";
import { readMergeJournal, writeMergeJournal } from "./merge-journal.js";
import { readSnapshotForHead, sameRemoteHead } from "./remote-snapshot.js";

export { PENDING_PUBLICATION };

interface PublicationReceipt {
  version: 1;
  attempt: string;
  snapshotId: string;
  digest: string;
  previousRevision: string | null;
}

function revisionDigest(revision: string) {
  return createHash("sha256").update(revision).digest("hex");
}

function imageDigest(snapshot: Snapshot) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        snapshot.id,
        snapshot.version,
        snapshot.createdAt,
        snapshot.machine,
        snapshot.profile,
        snapshot.selection,
        snapshot.localFields,
        snapshot.files.map((file) => [file.path, file.sha256]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ]),
    )
    .digest("hex");
}

async function readReceipt(file: string) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) throw new Error();
    const value = await readJsonIfExists<PublicationReceipt>(file);
    if (
      value?.version !== 1 ||
      typeof value.attempt !== "string" ||
      !value.attempt ||
      typeof value.snapshotId !== "string" ||
      !value.snapshotId ||
      typeof value.digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.digest) ||
      !(
        value.previousRevision === null ||
        (typeof value.previousRevision === "string" && /^[a-f0-9]{64}$/.test(value.previousRevision))
      )
    )
      throw new Error();
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error("Cannot verify the private publication receipt. Preserve it and review recovery.");
  }
}

export async function hasPendingPublication(config: AnySyncConfig) {
  return Boolean(await readReceipt(receiptPath(config)));
}

export async function requireNoPendingPublication(config: AnySyncConfig) {
  if (await hasPendingPublication(config)) throw new Error(PENDING_PUBLICATION);
}

async function clearReceipt(file: string, receipt: PublicationReceipt) {
  const current = await readReceipt(file);
  if (
    current?.attempt !== receipt.attempt ||
    current.digest !== receipt.digest ||
    current.previousRevision !== receipt.previousRevision ||
    current.snapshotId !== receipt.snapshotId
  )
    throw new Error(PENDING_PUBLICATION);
  await fs.unlink(file);
  await syncDirectory(path.dirname(file));
}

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

export async function verifyPendingPublication(
  config: AnySyncConfig,
  backend: SyncBackend,
  validate: () => void,
  signal?: AbortSignal,
) {
  const file = receiptPath(config);
  const receipt = await readReceipt(file);
  if (!receipt) throw new Error("Publication evidence changed; retry from a fresh review.");
  const head = await backend.readHead(signal);
  if (
    !head?.revision ||
    head.snapshotId !== receipt.snapshotId ||
    revisionDigest(head.revision) === receipt.previousRevision
  )
    throw new Error(PENDING_PUBLICATION);
  const snapshot = await readSnapshotForHead(backend, head, signal);
  if (receipt.digest !== imageDigest(snapshot) || !sameRemoteHead(backend, head, await backend.readHead(signal)))
    throw new Error(PENDING_PUBLICATION);
  const journal = await readMergeJournal(config);
  const merge = journal?.upload.id === receipt.snapshotId;
  signal?.throwIfAborted();
  validate();
  if (merge) {
    if (
      imageDigest(journal.upload) !== receipt.digest ||
      (journal.committedHead && !sameRemoteHead(backend, head, journal.committedHead))
    )
      throw new Error(PENDING_PUBLICATION);
    if (!journal.committedHead) await writeMergeJournal(config, { ...journal, committedHead: head });
  }
  validate();
  await clearReceipt(file, receipt);
  return merge;
}
