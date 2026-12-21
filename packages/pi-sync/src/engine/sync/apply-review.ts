import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { configuredSnapshotPathMatcher, syncSessionsSelected } from "../policy/directory.js";
import { agentDir, configuredSessionDir } from "../snapshot/session-paths.js";
import { createSnapshot, sessionStorageRoot } from "../snapshot/snapshot.js";
import { addTopLevelCaseVariantDeletes, resolveSelectedDeletions } from "../snapshot/snapshot-apply.js";
import type { Snapshot, SnapshotOptions } from "../snapshot/snapshot-types.js";
import { throwIfAborted } from "./signals.js";

export async function captureApplySource(profile: string, options: SnapshotOptions) {
  const reviewedSessionDir =
    !options.scope && syncSessionsSelected(options) && configuredSnapshotPathMatcher(options)("settings.json")
      ? sessionStorageRoot(agentDir(), options.sessionDir ?? (await configuredSessionDir()))
      : undefined;
  const local = await createSnapshot(profile, { ...options, sessionDir: reviewedSessionDir ?? options.sessionDir });
  return { local, reviewedSessionDir };
}

export async function reviewSelectedDeletions(
  local: Snapshot,
  incoming: Snapshot,
  options: SnapshotOptions,
  protectedPaths: ReadonlySet<string>,
) {
  const reviewedDeletions = await resolveSelectedDeletions(local, incoming, options, protectedPaths);
  if (!reviewedDeletions.size) return { reviewedDeletions, preview: local };
  const root = agentDir();
  const files = local.files.map((file) => {
    const deletion = reviewedDeletions.get(path.join(root, file.path));
    return deletion ? { ...file, path: path.basename(deletion.target) } : file;
  });
  return { reviewedDeletions, preview: { ...local, files } };
}

export interface CaseCleanupReview {
  path: string;
  fingerprint: string;
}

export async function inspectCaseCleanup(snapshot: Snapshot, options: SnapshotOptions): Promise<CaseCleanupReview[]> {
  const { signal } = options;
  throwIfAborted(signal);
  const root = agentDir();
  const plan = await addTopLevelCaseVariantDeletes(root, { writes: [], deletes: [] }, snapshot, options);
  throwIfAborted(signal);
  const review: CaseCleanupReview[] = [];
  for (const target of plan.deletes.sort()) {
    const stat = await fs.lstat(target);
    throwIfAborted(signal);
    const hash = createHash("sha256");
    if (stat.isSymbolicLink()) hash.update(await fs.readlink(target));
    else {
      if (!stat.isFile()) throw new Error("Case-variant path is no longer a regular file or symlink.");
      const handle = await fs.open(
        target,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
      );
      try {
        throwIfAborted(signal);
        const opened = await handle.stat();
        if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino)
          throw new Error("Case-variant file changed while preparing review.");
        for await (const bytes of handle.createReadStream({ autoClose: false, signal })) {
          throwIfAborted(signal);
          hash.update(bytes);
        }
      } finally {
        await handle.close();
      }
    }
    throwIfAborted(signal);
    review.push({
      path: path.basename(target),
      fingerprint: `${stat.dev}:${stat.ino}:${stat.mode}:${hash.digest("hex")}`,
    });
  }
  return review;
}

export async function revalidateCaseCleanup(
  expected: readonly CaseCleanupReview[],
  snapshot: Snapshot,
  options: SnapshotOptions,
) {
  const current = await inspectCaseCleanup(snapshot, options);
  if (JSON.stringify(current) !== JSON.stringify(expected))
    throw new Error("Case-variant paths changed during transfer review; reopen the preview.");
}
