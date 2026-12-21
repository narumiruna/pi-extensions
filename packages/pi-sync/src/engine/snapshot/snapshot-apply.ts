import { createHash } from "node:crypto";
import type { BigIntStats, Dirent, Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { assertWithinRoot, isDeniedPath, isPathInside, parentPaths, safeJoin, toPosix } from "../paths.js";
import { compileSyncPolicyExclude } from "../policy/directory.js";
import { collidingPaths } from "../policy/path-identity.js";
import { assertSnapshotExcludesDebugLog, requireLegacyTransferPolicy } from "../policy/selection.js";
import { assertAgentDirectorySnapshotBound } from "../policy/snapshot-bounds.js";
import { stateDir } from "../state/state-directory.js";
import { agentDir, requireStableMergeSessionRoot } from "./session-paths.js";
import {
  agentDirectoryConfiguredSessionDir,
  agentDirectoryInventory,
  createSnapshot,
  isSessionFilePath,
  isSessionPath,
  observeSnapshot,
  sessionStorageRoot,
  snapshotIncludesSessions,
  snapshotTarget,
} from "./snapshot.js";
import { assertProjectedAgentDirectoryBudget } from "./snapshot-entry-projection.js";
import { agentDirectoryPhysicalSessionPath, assertUnexcludedTargets } from "./snapshot-exclude-safety.js";
import { assertCanonicalMutationTargets } from "./snapshot-mutation-queues.js";
import { decodeBase64Strict } from "./snapshot-payload.js";
import { reviewedSnapshotPreimages } from "./snapshot-reviewed-preimages.js";
import {
  applySnapshotTransaction,
  recoverPendingSnapshotTransactions,
  type SkippedSnapshotWrite,
} from "./snapshot-transaction.js";
import { recheckUnchangedFile, verifyUnchangedFile } from "./snapshot-transaction-images.js";
import type { Snapshot, SnapshotApplyPlan, SnapshotFileHash, SnapshotOptions } from "./snapshot-types.js";

function sha256(value: Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

function fileHashMap(snapshot: Snapshot) {
  return Object.fromEntries(snapshot.files.map((file) => [file.path, file.sha256]));
}

interface SelectedDeletion {
  target: string;
  sha256: string;
  stat: BigIntStats;
}

export async function resolveSelectedDeletions(
  current: Snapshot,
  incoming: Snapshot,
  options: SnapshotOptions,
  protectedPaths: ReadonlySet<string>,
  reviewed?: ReadonlyMap<string, SelectedDeletion>,
) {
  const result = new Map<string, SelectedDeletion>();
  if (options.scope === "agent-directory" || incoming.selection?.version === 3) return result;
  const root = agentDir();
  const excluded = compileSyncPolicyExclude(options);
  const retained = new Set(incoming.files.map((file) => toPosix(file.path)));
  const missing = current.files.filter(
    ({ path }) => !path.includes("/") && !retained.has(path) && !protectedPaths.has(path) && !excluded(path),
  );
  if (reviewed && reviewed.size !== missing.length) throw new Error("Selected deletions changed; reopen the review.");
  if (!missing.length) return result;

  const entries = new Map<string, Dirent | null>();
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const key = entry.name.toLowerCase();
    entries.set(key, entries.has(key) ? null : entry);
  }
  assertMutationCurrent(options);
  for (const file of missing) {
    const entry = entries.get(file.path.toLowerCase());
    if (!entry?.isFile() || !isSafeSnapshotPath(entry.name) || excluded(entry.name))
      throw new Error("Selected deletion has a missing, unsafe or ambiguous spelling; review the local files.");
    if (file.path === "settings.json" && entry.name !== file.path) requireStableMergeSessionRoot(current, incoming);
    const target = safeJoin(root, entry.name);
    const logical = safeJoin(root, file.path);
    const previous = reviewed?.get(logical);
    if (reviewed) {
      if (!previous || previous.target !== target || previous.sha256 !== file.sha256)
        throw new Error("Selected deletion changed during transfer review; reopen the preview.");
      await recheckUnchangedFile(target, previous.stat, options, "Selected deletion");
      result.set(logical, previous);
    } else {
      const stat = await verifyUnchangedFile(
        target,
        decodeBase64Strict(file.contentBase64, file.path),
        options,
        "Selected deletion",
      );
      result.set(logical, { target, sha256: file.sha256, stat });
    }
  }
  return result;
}

async function planSnapshotApply(
  snapshot: Snapshot,
  current: Snapshot,
  protectedRelativePaths: Set<string>,
  options: SnapshotOptions,
  deletions: ReadonlyMap<string, SelectedDeletion>,
) {
  const root = agentDir();
  const { sessionDir } = options;
  const plan = await addTopLevelCaseVariantDeletes(
    root,
    protectSnapshotApplyPlan(
      root,
      preflightSnapshotApply(root, snapshot, current, options),
      protectedRelativePaths,
      sessionDir,
    ),
    snapshot,
    options,
  );
  plan.deletes = plan.deletes.map((target) => deletions.get(target)?.target ?? target);
  const currentHashes = new Map(current.files.map(({ path, sha256 }) => [path, sha256]));
  const dependencies = collidingPaths([...plan.deletes, ...plan.writes.map(({ target }) => target)].map(toPosix));
  const unchangedHashes = new Map<string, string>();
  for (const file of snapshot.files) {
    if (currentHashes.get(file.path) !== file.sha256) continue;
    const target = snapshotTarget(root, file.path, sessionDir);
    if (!dependencies.has(toPosix(target))) unchangedHashes.set(target, file.sha256);
  }
  return { plan, unchangedHashes };
}

export async function preflightPullTargets(
  snapshot: Snapshot,
  current: Snapshot,
  protectedPaths: Set<string>,
  options: SnapshotOptions & { reviewedDeletions: ReadonlyMap<string, SelectedDeletion> },
) {
  const { plan, unchangedHashes } = await planSnapshotApply(
    snapshot,
    current,
    protectedPaths,
    options,
    options.reviewedDeletions,
  );
  const skipped = await preflightSnapshotMutations(agentDir(), plan, options.sessionDir, options, unchangedHashes);
  const unchanged = new Set(skipped.map(({ target }) => target));
  const targets = [
    ...plan.deletes,
    ...plan.writes.map(({ target }) => target).filter((target) => !unchanged.has(target)),
  ];
  await assertCanonicalMutationTargets(targets, options);
  return targets;
}

export async function applySnapshot(
  snapshot: Snapshot,
  protectedRelativePaths = new Set<string>(),
  options: Pick<
    SnapshotOptions,
    | "include"
    | "exclude"
    | "scope"
    | "reinclude"
    | "sessionDir"
    | "syncFiles"
    | "syncSessions"
    | "extraFiles"
    | "signal"
    | "validateMutation"
    | "validateApplyReview"
    | "expectedFileHashes"
  > & {
    reviewedLocal?: Pick<Snapshot, "files">;
    reviewedSessionDir?: string;
    reviewedDeletions?: ReadonlyMap<string, SelectedDeletion>;
    onApplyStart?: () => void;
    rejectPendingRecovery?: boolean;
  } = {},
) {
  requireLegacyTransferPolicy(snapshot);
  assertSnapshotExcludesDebugLog(snapshot);
  const root = agentDir();
  if (snapshot.version === 5 && options.scope !== "agent-directory")
    throw new Error("Agent-directory snapshot apply requires the local agent-directory policy.");
  const { reviewedLocal, reviewedSessionDir } = options;
  let sessionDir = options.sessionDir;
  if (options.scope === "agent-directory")
    sessionDir = sessionStorageRoot(
      root,
      sessionDir ?? (await agentDirectoryConfiguredSessionDir(options.signal, root)),
    );
  else if (reviewedLocal && reviewedSessionDir) sessionDir = sessionStorageRoot(root, sessionDir);
  options.validateMutation?.();
  options = { ...options, sessionDir };
  const excluded = excludedApplyPath(root, options);
  snapshot = { ...snapshot, files: snapshot.files.filter((file) => !excluded(file.path)) };
  const transactionOptions = {
    ...options,
    protectedTargets: [...protectedRelativePaths].map((relative) => snapshotTarget(root, relative, sessionDir)),
    expectedPreimages: new Map(
      Object.entries(options.expectedFileHashes ?? {})
        .filter(([relative]) => !excluded(relative))
        .map(([relative, hash]) => [
          snapshotTarget(root, relative, sessionDir),
          hash === null ? "missing" : `file:${hash}`,
        ]),
    ),
  };
  options.validateMutation?.();
  await recoverPendingSnapshotTransactions(transactionOptions);
  const current = await createSnapshot(snapshot.profile, {
    ...options,
    ...(options.scope === undefined && options.include === undefined
      ? { syncSessions: snapshotIncludesSessions(snapshot) }
      : {}),
    sessionDir,
  });
  const inventory = agentDirectoryInventory(current);
  if (reviewedLocal) {
    let scanned: SnapshotFileHash[] = current.files;
    if (reviewedSessionDir && reviewedSessionDir !== sessionDir) {
      const source = await observeSnapshot({ ...options, include: ["sessions"], sessionDir: reviewedSessionDir });
      const incoming = fileHashMap(snapshot);
      if (current.files.some((file) => isSessionPath(file.path) && incoming[file.path] !== file.sha256))
        throw new Error("The new session directory contains unreviewed sessions; review its contents before applying.");
      scanned = [...current.files.filter((file) => !isSessionPath(file.path)), ...source.files];
    }
    if (!sameReviewedFiles(scanned, reviewedLocal))
      throw new Error("Reviewed local files changed before apply; reopen the transfer preview.");
  }
  if (options.scope === "agent-directory") {
    assertAgentDirectorySnapshotBound([
      ...snapshot.files.filter(({ path }) => !protectedRelativePaths.has(path)),
      ...current.files.filter(({ path }) => protectedRelativePaths.has(path)),
    ]);
  }
  const deletions = await resolveSelectedDeletions(
    current,
    snapshot,
    options,
    protectedRelativePaths,
    options.reviewedDeletions,
  );
  const selectedDeletions = new Map<string, BigIntStats>();
  for (const [logical, { target, sha256, stat }] of deletions) {
    const expected = transactionOptions.expectedPreimages.get(logical);
    if (expected !== undefined && expected !== `file:${sha256}`)
      throw new Error("Reviewed deletion preimage changed before apply.");
    transactionOptions.expectedPreimages.delete(logical);
    transactionOptions.expectedPreimages.set(target, `file:${sha256}`);
    selectedDeletions.set(target, stat);
  }
  const { plan, unchangedHashes } = await planSnapshotApply(
    snapshot,
    current,
    protectedRelativePaths,
    options,
    deletions,
  );
  if (inventory) {
    assertProjectedAgentDirectoryBudget(
      inventory,
      {
        deletes: plan.deletes,
        writes: [
          ...plan.writes.map(({ target, content }) => ({ target, size: content.length })),
          { target: stateDir(root) },
        ],
      },
      options,
    );
  }
  const skipped = inventory
    ? await preflightSnapshotMutations(root, plan, sessionDir, options, unchangedHashes)
    : undefined;
  if (reviewedLocal || inventory) {
    const images = reviewedSnapshotPreimages(root, sessionDir, current.files, plan, inventory, deletions);
    if (reviewedLocal && inventory) {
      const approved = reviewedSnapshotPreimages(
        root,
        sessionDir,
        reviewedLocal.files,
        plan,
        agentDirectoryInventory(reviewedLocal),
      );
      if ([...images].some(([target, image]) => image !== approved.get(target)))
        throw new Error("Reviewed directory preimage changed before apply; reopen the transfer preview.");
    }
    for (const [target, image] of images) {
      const existing = transactionOptions.expectedPreimages.get(target);
      if (existing !== undefined && existing !== image) throw new Error("Reviewed preimage evidence is inconsistent.");
      transactionOptions.expectedPreimages.set(target, image);
    }
  }
  await applySnapshotTransaction(
    plan,
    { ...transactionOptions, selectedDeletions },
    skipped ?? (await preflightSnapshotMutations(root, plan, sessionDir, options, unchangedHashes)),
  );
  return appliedFileHashMap(snapshot, current, protectedRelativePaths);
}

function sameReviewedFiles(scanned: SnapshotFileHash[], reviewed: Pick<Snapshot, "files">) {
  const hashes = new Map(scanned.map((file) => [file.path, file.sha256]));
  return (
    scanned.length === reviewed.files.length && reviewed.files.every((file) => hashes.get(file.path) === file.sha256)
  );
}

export function preflightSnapshotApply(
  root: string,
  snapshot: Snapshot,
  current: Snapshot,
  options: SnapshotOptions = {},
): SnapshotApplyPlan {
  requireLegacyTransferPolicy(snapshot);
  assertSnapshotExcludesDebugLog(snapshot);
  const seenPaths = new Set<string>();
  const remotePaths = new Set<string>();
  const writes: Array<{ target: string; content: Buffer }> = [];
  const deletes: string[] = [];
  const excluded = excludedApplyPath(root, options);

  for (const file of snapshot.files) {
    const normalized = toPosix(file.path);
    if (options.scope === "agent-directory" && excluded(normalized)) continue;
    if (!isSafeSnapshotPath(file.path)) {
      throw new Error(`Unsafe path in snapshot: ${file.path}`);
    }
    if (isSessionPath(normalized) && !isSessionFilePath(normalized)) {
      throw new Error(`Unsafe session path in snapshot: ${file.path}`);
    }
    if (excluded(normalized)) continue;
    if (seenPaths.has(normalized)) throw new Error(`Duplicate path in snapshot: ${normalized}`);
    seenPaths.add(normalized);
    remotePaths.add(normalized);

    const target = snapshotTarget(root, normalized, options.sessionDir);
    const content = decodeBase64Strict(file.contentBase64, normalized);
    if (sha256(content) !== file.sha256) throw new Error(`Checksum mismatch in snapshot file: ${normalized}`);
    writes.push({ target, content });
  }

  const deletePaths = new Set<string>();
  const inventory = options.scope === "agent-directory" ? agentDirectoryInventory(current) : undefined;
  for (const { target } of writes) {
    if (inventory?.entries.get(target) === "directory") deletePaths.add(target);
  }
  for (const file of current.files) {
    const normalized = toPosix(file.path);
    if (excluded(normalized)) continue;
    if (!remotePaths.has(normalized)) {
      deletePaths.add(snapshotTarget(root, normalized, options.sessionDir));
    }
    for (const remotePath of parentPaths(normalized)) {
      if (remotePaths.has(remotePath)) {
        deletePaths.add(snapshotTarget(root, remotePath, options.sessionDir));
      }
    }
  }
  deletes.push(...deletePaths);

  return { writes, deletes };
}

export function protectSnapshotApplyPlan(
  root: string,
  plan: SnapshotApplyPlan,
  protectedRelativePaths: Set<string>,
  sessionDir?: string,
): SnapshotApplyPlan {
  if (protectedRelativePaths.size === 0) return plan;
  const protectedTargets = new Set(
    [...protectedRelativePaths].map((relativePath) => snapshotTarget(root, relativePath, sessionDir)),
  );
  return {
    writes: plan.writes.filter((item) => !protectedTargets.has(item.target)),
    deletes: plan.deletes.filter((target) => !protectedTargets.has(target)),
  };
}

export async function addTopLevelCaseVariantDeletes(
  root: string,
  plan: SnapshotApplyPlan,
  snapshot: Pick<Snapshot, "files" | "selection">,
  options: SnapshotOptions = {},
): Promise<SnapshotApplyPlan> {
  if (options.scope === "agent-directory" || snapshot.selection?.version === 3) return plan;
  const excluded = compileSyncPolicyExclude(options);
  const topLevelPaths = new Map<string, string>();
  for (const file of snapshot.files) {
    const normalized = toPosix(file.path);
    if (!normalized.includes("/") && isSafeSnapshotPath(file.path) && !excluded(normalized)) {
      topLevelPaths.set(normalized.toLowerCase(), normalized);
    }
  }
  if (topLevelPaths.size === 0) return plan;

  let entries: Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return plan;
    throw error;
  }

  const deletes = new Set(plan.deletes);
  for (const entry of entries) {
    const canonicalPath = topLevelPaths.get(entry.name.toLowerCase());
    if (
      canonicalPath &&
      entry.name !== canonicalPath &&
      !excluded(entry.name) &&
      (entry.isFile() || entry.isSymbolicLink())
    ) {
      deletes.add(safeJoin(root, entry.name));
    }
  }
  return { ...plan, deletes: [...deletes] };
}

export function appliedFileHashMap(snapshot: Snapshot, current: Snapshot, protectedRelativePaths: Set<string>) {
  const hashes = fileHashMap(snapshot);
  if (protectedRelativePaths.size === 0) return hashes;
  const currentHashes = fileHashMap(current);
  for (const relativePath of protectedRelativePaths) {
    const normalized = toPosix(relativePath);
    if (currentHashes[normalized]) {
      hashes[normalized] = currentHashes[normalized];
    } else {
      delete hashes[normalized];
    }
  }
  return hashes;
}

function isSafeSnapshotPath(relativePath: string) {
  if (relativePath.includes("\\")) return false;
  const normalized = toPosix(relativePath);
  return (
    Boolean(normalized) &&
    !normalized.endsWith("/") &&
    normalized !== "." &&
    normalized !== ".." &&
    !normalized.startsWith("../") &&
    !path.posix.isAbsolute(normalized) &&
    path.posix.normalize(normalized) === normalized &&
    !isDeniedPath(normalized)
  );
}

function excludedApplyPath(root: string, options: SnapshotOptions) {
  const excluded = compileSyncPolicyExclude(options);
  if (options.scope !== "agent-directory") return excluded;
  const physicalSessionPath = agentDirectoryPhysicalSessionPath(root, options.sessionDir);
  return (relative: string) =>
    excluded(relative) ||
    (/^sessions(?:\/|$)/iu.test(relative) ? !isSessionFilePath(relative) : physicalSessionPath(relative));
}

type MutationGuards = Pick<
  SnapshotOptions,
  "signal" | "validateMutation" | "exclude" | "scope" | "include" | "reinclude"
>;

export async function preflightSnapshotMutations(
  root: string,
  plan: { deletes: string[]; writes: Array<{ target: string; content: Buffer }> },
  sessionDir?: string,
  options: MutationGuards = {},
  unchangedHashes?: ReadonlyMap<string, string>,
): Promise<SkippedSnapshotWrite[]> {
  const skipped: SkippedSnapshotWrite[] = [];
  assertMutationCurrent(options);
  await assertUnexcludedTargets(root, [...plan.deletes, ...plan.writes.map((item) => item.target)], {
    ...options,
    sessionDir,
  });
  assertMutationCurrent(options);
  const deletePaths = new Set(plan.deletes);
  for (const target of plan.deletes) {
    await assertNoSymlinkParents(rootForTarget(root, target, sessionDir), target, options);
    assertMutationCurrent(options);
  }
  for (const item of plan.writes) {
    const stat = await prepareSnapshotWrite(
      rootForTarget(root, item.target, sessionDir),
      item.target,
      deletePaths,
      options,
    );
    assertMutationCurrent(options);
    const hash = unchangedHashes?.get(item.target);
    if (hash !== undefined && stat?.isFile() && stat.nlink === 1) {
      const canonical = await fs.realpath(item.target);
      assertMutationCurrent(options);
      if (canonical === item.target) skipped.push({ ...item, preimage: `file:${hash}` });
    }
  }
  return skipped;
}

function assertMutationCurrent(options: MutationGuards) {
  options.validateMutation?.();
  options.signal?.throwIfAborted();
}

async function guardedStat(target: string, options: MutationGuards) {
  assertMutationCurrent(options);
  let stat: Stats;
  try {
    stat = await fs.lstat(target);
  } catch (error) {
    assertMutationCurrent(options);
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  assertMutationCurrent(options);
  return stat;
}

function rootForTarget(root: string, target: string, sessionDir?: string) {
  const sessionRoot = sessionDir ? sessionStorageRoot(root, sessionDir) : undefined;
  if (sessionRoot && isPathInside(sessionRoot, target)) return sessionRoot;
  return root;
}

async function prepareSnapshotWrite(root: string, target: string, deletePaths: Set<string>, options: MutationGuards) {
  const parentWillBeReplaced = await ensureSafeDirectory(root, path.dirname(target), deletePaths, options);
  assertMutationCurrent(options);
  if (parentWillBeReplaced) return;
  const stat = await guardedStat(target, options);
  assertMutationCurrent(options);
  if (stat?.isSymbolicLink()) throw new Error(`Refusing to overwrite symlink during snapshot apply: ${target}`);
  if (stat?.isDirectory() && !deletePaths.has(target)) {
    throw new Error(`Refusing to overwrite directory during snapshot apply: ${target}`);
  }
  return stat;
}

async function ensureSafeDirectory(root: string, directory: string, deletePaths: Set<string>, options: MutationGuards) {
  assertMutationCurrent(options);
  assertWithinRoot(root, directory);
  const rootPath = path.resolve(root);
  const relative = path.relative(rootPath, path.resolve(directory));
  let current = rootPath;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = await guardedStat(current, options);
    assertMutationCurrent(options);
    if (stat) {
      if (stat.isSymbolicLink()) throw new Error(`Refusing to follow symlink during snapshot apply: ${current}`);
      if (!stat.isDirectory()) {
        if (deletePaths.has(current)) return true;
        throw new Error(`Snapshot path parent is not a directory: ${current}`);
      }
    } else return true;
  }
  return false;
}

async function assertNoSymlinkParents(root: string, target: string, options: MutationGuards) {
  assertMutationCurrent(options);
  assertWithinRoot(root, target);
  const rootPath = path.resolve(root);
  const relative = path.relative(rootPath, path.resolve(target));
  let current = rootPath;
  const parts = relative.split(path.sep).filter(Boolean);
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    const stat = await guardedStat(current, options);
    assertMutationCurrent(options);
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new Error(`Refusing to follow symlink during snapshot apply: ${current}`);
    if (!stat.isDirectory()) throw new Error(`Snapshot path parent is not a directory: ${current}`);
  }
}
