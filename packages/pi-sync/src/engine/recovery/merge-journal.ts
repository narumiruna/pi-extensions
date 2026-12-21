import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { RemoteHead, SyncBackend } from "../backends/sync-backend.js";
import { configuredSnapshotPathMatcher, syncDirectoryPolicyKey } from "../policy/directory.js";
import { normalizeSyncExclude } from "../policy/exclude.js";
import { sameLocalFields, validateSnapshotFieldPolicy } from "../policy/local-fields.js";
import { validatedMergeCollisions } from "../policy/merge-files.js";
import { sameSnapshotSelection, validateSnapshotSelection } from "../policy/selection.js";
import { retiredIgnorePolicy } from "../settings/retired-ignore-policy.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { portableSnapshot } from "../snapshot/local-fields.js";
import { validatePortableSnapshot } from "../snapshot/portable-snapshot.js";
import type { Snapshot } from "../snapshot/snapshot-types.js";
import { readJsonIfExists, syncDirectory, writeJson } from "../state/json-file.js";
import { statePathForConfig, syncStateFingerprint } from "../state/sync-state-store.js";
import type { PartialProgress } from "../sync/partial-progress.js";
import { fileHashMap, sameHashes } from "../sync/sync-state.js";

export interface MergeJournal {
  version: 1;
  identity: string;
  before: Snapshot;
  after: Snapshot;
  accepted?: Snapshot;
  progress?: PartialProgress;
  upload: Snapshot;
  expectedHead: RemoteHead;
  committedHead?: RemoteHead;
  publicationTracked?: true;
  applyOnly?: boolean;
  backup: string;
  stateIdentity: string;
  sessionRoot?: string;
  warnings?: string[];
}

export function mergeJournalIdentity(config: AnySyncConfig, backendIdentity: string) {
  return JSON.stringify([
    config.setupName,
    backendIdentity,
    [...config.include].sort(),
    config.localFields ?? null,
    ...(config.scope === "agent-directory"
      ? [syncDirectoryPolicyKey(config)]
      : config.exclude === undefined
        ? []
        : ["exclude", normalizeSyncExclude(config.exclude).map((rule) => rule.toLowerCase())]),
  ]);
}

export function mergeJournalPath(config: AnySyncConfig) {
  return `${statePathForConfig(config)}.merge-journal.json`;
}

export async function readMergeJournal(config: AnySyncConfig): Promise<MergeJournal | undefined> {
  let journal: MergeJournal | undefined;
  try {
    const stat = await fs.lstat(mergeJournalPath(config));
    if (!stat.isFile() || stat.size > 384 * 1024 * 1024) throw new Error("Unsafe or oversized journal.");
    journal = await readJsonIfExists<MergeJournal>(mergeJournalPath(config));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error("Cannot read the private merge journal; preserve it and review recovery.");
  }
  if (journal === undefined) return;
  const version: unknown = journal?.version;
  if (journal && (version === 2 || version === 3 || Object.hasOwn(journal, "ignoreSource")))
    throw retiredIgnorePolicy("recovery");
  if (
    journal?.version !== 1 ||
    typeof journal.identity !== "string" ||
    typeof journal.backup !== "string" ||
    typeof journal.stateIdentity !== "string" ||
    (journal.publicationTracked !== undefined && journal.publicationTracked !== true) ||
    (journal.applyOnly !== undefined &&
      (journal.applyOnly !== true ||
        !journal.committedHead ||
        journal.committedHead.revision !== journal.expectedHead?.revision ||
        journal.committedHead.snapshotId !== journal.expectedHead?.snapshotId ||
        journal.upload?.id !== journal.expectedHead?.snapshotId)) ||
    (journal.sessionRoot !== undefined &&
      (typeof journal.sessionRoot !== "string" ||
        !path.isAbsolute(journal.sessionRoot) ||
        path.resolve(journal.sessionRoot) !== journal.sessionRoot)) ||
    (journal.warnings !== undefined &&
      (!Array.isArray(journal.warnings) ||
        journal.warnings.length > 64 ||
        journal.warnings.some((item) => typeof item !== "string"))) ||
    !journal.expectedHead ||
    typeof journal.expectedHead.revision !== "string" ||
    !journal.before ||
    !journal.after ||
    !journal.upload ||
    !Array.isArray(journal.before.files) ||
    !Array.isArray(journal.after.files) ||
    !Array.isArray(journal.upload.files)
  )
    throw new Error("Unsupported or damaged merge journal; preserve it and review recovery before syncing.");
  try {
    const pinnedPaths = new Set(journal.progress?.groups.flatMap((group) => group.paths) ?? []);
    for (const snapshot of [
      journal.before,
      journal.after,
      journal.upload,
      ...(journal.accepted ? [journal.accepted] : []),
    ]) {
      validateSnapshotFieldPolicy(snapshot);
      validateSnapshotSelection(snapshot);
      if (
        ![1, 2, 3, 4, 5].includes(snapshot.version) ||
        typeof snapshot.id !== "string" ||
        typeof snapshot.profile !== "string" ||
        snapshot.files.length > 16_384 ||
        snapshot.files.reduce(
          (bytes, file) =>
            bytes + (typeof file?.contentBase64 === "string" ? file.contentBase64.length * 0.75 : Infinity),
          0,
        ) >
          64 * 1024 * 1024
      )
        throw new Error("Invalid journal input.");
      if (snapshot.selection?.scope) {
        const configured = configuredSnapshotPathMatcher(snapshot.selection);
        if (snapshot.files.some((file) => typeof file?.path !== "string" || !configured(file.path)))
          throw new Error("Journal retains paths outside its recorded directory policy.");
      }
      for (const filePath of validatedMergeCollisions(snapshot.files, process.platform)) {
        if (!pinnedPaths.has(filePath)) throw new Error("Invalid journal collision group.");
      }
    }
    validatePortableSnapshot(journal.upload);
    if (journal.upload.version >= 2 && !journal.accepted)
      throw new Error("Portable merge journal requires an explicit accepted projection.");
    if (journal.accepted) validatePortableSnapshot(journal.accepted);
  } catch {
    throw new Error("Invalid merge journal paths, metadata, or bytes; preserve evidence for review.");
  }
  try {
    if (
      journal.accepted &&
      (!sameLocalFields(journal.accepted.localFields, journal.upload.localFields) ||
        !sameHashes(
          fileHashMap(portableSnapshot(journal.after, journal.upload.localFields)),
          fileHashMap(portableSnapshot(journal.accepted, journal.upload.localFields)),
        ))
    )
      throw new Error("Projection mismatch.");
  } catch {
    throw new Error("Invalid accepted merge projection; preserve journal evidence.");
  }
  if (journal.progress) {
    const known = new Set([
      ...Object.keys(journal.progress.previous?.lastFileHashes ?? {}),
      ...[...journal.before.files, ...journal.after.files, ...journal.upload.files].map((file) => file.path),
    ]);
    const progress = journal.progress;
    if (
      !config.partialSync ||
      !progress.previous ||
      syncStateFingerprint(progress.previous) !== journal.stateIdentity ||
      !Array.isArray(progress.groups) ||
      progress.groups.length > 16_384 ||
      progress.groups.some(
        (group) =>
          !Array.isArray(group.paths) ||
          !group.paths.length ||
          group.paths.length > 16_384 ||
          group.paths.some((filePath) => !known.has(filePath)) ||
          !/^[a-f0-9-]{36}$/u.test(group.artifact),
      )
    )
      throw new Error("Invalid partial acceptance metadata; preserve journal evidence.");
  }
  if (journal.progress) {
    const before = fileHashMap(journal.before);
    const after = fileHashMap(journal.after);
    const { readConflictArtifact } = await import("../sync/conflict-artifacts.js");
    const backendIdentity = (JSON.parse(journal.identity) as unknown[])[1];
    if (typeof backendIdentity !== "string") throw new Error("Invalid partial backend identity.");
    const byArtifact = new Map<string, typeof journal.progress.groups>();
    for (const group of journal.progress.groups) {
      const groups = byArtifact.get(group.artifact) ?? [];
      groups.push(group);
      byArtifact.set(group.artifact, groups);
    }
    for (const [token, groups] of byArtifact) {
      const artifact = await readConflictArtifact(config, backendIdentity, token);
      const retainedGroups = new Set(artifact.groups.map((group) => JSON.stringify(group.paths)));
      const remote = fileHashMap(artifact.remote);
      const upload = fileHashMap(journal.upload);
      for (const group of groups) {
        if (!retainedGroups.has(JSON.stringify(group.paths)))
          throw new Error("Partial group does not match retained artifact evidence.");
        for (const filePath of group.paths)
          if (
            before[filePath] !== after[filePath] ||
            remote[filePath] !== upload[filePath] ||
            journal.progress.previous.lastFileHashes[filePath] !== artifact.state.lastFileHashes[filePath]
          )
            throw new Error("Withheld version changed in journal; preserve evidence.");
      }
    }
  }
  return journal;
}

export async function writeMergeJournal(config: AnySyncConfig, journal: MergeJournal) {
  await writeJson(mergeJournalPath(config), journal, { maxBytes: 384 * 1024 * 1024 });
}

export async function clearMergeJournal(config: AnySyncConfig) {
  await fs.rm(mergeJournalPath(config), { force: true });
  await syncDirectory(path.dirname(mergeJournalPath(config)));
}

export async function retireMergeJournal(config: AnySyncConfig) {
  const journal = await readMergeJournal(config);
  if (!journal) return;
  await archiveMergeJournal(config);
}

async function archiveMergeJournal(config: AnySyncConfig) {
  const file = mergeJournalPath(config);
  await fs.rename(file, `${file}.${randomUUID()}.resolved`);
  await syncDirectory(path.dirname(file));
}

export function sameMergeRecoveryHead(
  backend: Pick<SyncBackend, "sameRevision">,
  left: RemoteHead | undefined,
  right: RemoteHead | undefined,
) {
  if (!left || !right) return left === right;
  return (
    backend.sameRevision(left.revision, right.revision) &&
    left.snapshotId === right.snapshotId &&
    left.snapshotRef === right.snapshotRef &&
    sameSnapshotSelection(left.selection, right.selection)
  );
}

export async function requireNoMergeJournal(config: AnySyncConfig, options: { force?: boolean } = {}) {
  const journal = await readMergeJournal(config);
  if (!journal) return;
  if (!journal.committedHead && !journal.publicationTracked)
    throw new Error(
      "A merged transfer needs recovery. An older merge may still publish. Preserve the journal and backup. Run /sync sync to check the publication before a directional transfer.",
    );
  if (!options.force) {
    throw new Error(
      "A merged transfer needs recovery. Run /sync sync to reconcile it. If newer local edits or remote revisions prevent recovery, review /sync diff and explicitly choose push --force or pull --force; the selected directional result will archive the old journal, not restore old bytes. Keep its backup; do not downgrade while recovery is pending.",
    );
  }
}
