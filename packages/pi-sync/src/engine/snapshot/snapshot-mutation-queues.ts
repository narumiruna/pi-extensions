import fs from "node:fs/promises";
import path from "node:path";
import { type EngineHost, engineHost, withEngineMutationQueue as withFileMutationQueue } from "../host.js";
import { syncDirectory } from "../state/json-file.js";

type MutationGuards = { signal?: AbortSignal; validateMutation?: () => void };

function assertCurrent(options: MutationGuards) {
  options.validateMutation?.();
  options.signal?.throwIfAborted();
}

function isMissing(error: unknown) {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function targetMissing(target: string, options: MutationGuards) {
  assertCurrent(options);
  try {
    await fs.lstat(target);
    assertCurrent(options);
    return false;
  } catch (error) {
    assertCurrent(options);
    if (!isMissing(error)) throw error;
    return true;
  }
}

async function queueKey(target: string, options: MutationGuards) {
  assertCurrent(options);
  try {
    const key = await fs.realpath(target);
    assertCurrent(options);
    return key;
  } catch (error) {
    assertCurrent(options);
    if (!isMissing(error)) throw error;
    return path.resolve(target);
  }
}

async function assertCanonicalParent(target: string, options: MutationGuards) {
  const parent = path.dirname(path.resolve(target));
  const suffix: string[] = [];
  for (let current = parent; ; current = path.dirname(current)) {
    assertCurrent(options);
    let canonical: string;
    try {
      canonical = await fs.realpath(current);
    } catch (error) {
      assertCurrent(options);
      if (!isMissing(error) || path.dirname(current) === current) throw error;
      suffix.unshift(path.basename(current));
      continue;
    }
    assertCurrent(options);
    if (path.join(canonical, ...suffix) !== parent)
      throw new Error(
        "Snapshot mutation through an aliased parent is unsafe; use the canonical agent/session path. Transaction evidence retained for review.",
      );
    return;
  }
}

export async function assertCanonicalMutationTargets(targets: readonly string[], options: MutationGuards) {
  for (const target of targets) await assertCanonicalParent(target, options);
}

export async function createMutationParents(target: string, options: MutationGuards) {
  const parent = path.dirname(target);
  if (!(await targetMissing(parent, options))) return;
  await assertCanonicalParent(target, options);
  const missing: string[] = [];
  for (let directory = parent; await targetMissing(directory, options); directory = path.dirname(directory)) {
    if (directory === path.dirname(directory)) throw new Error("Snapshot target has no existing ancestor.");
    missing.unshift(directory);
  }
  for (const directory of missing) {
    assertCurrent(options);
    await fs.mkdir(directory);
    assertCurrent(options);
    await syncDirectory(path.dirname(directory));
    assertCurrent(options);
  }
}

export async function withTargetQueues<T>(
  targets: readonly string[],
  options: MutationGuards,
  action: (heldKeys: ReadonlySet<string>) => Promise<T>,
  coordinator: Pick<EngineHost, "mutate" | "reserveTargets"> = engineHost(),
): Promise<T> {
  await assertCanonicalMutationTargets(targets, options);
  const keys = new Set<string>();
  const missing = new Set<string>();
  for (const target of targets) {
    if (await targetMissing(target, options)) missing.add(target);
    const key = await queueKey(target, options);
    if (keys.has(key)) throw new Error("Transaction targets alias the same file.");
    keys.add(key);
  }
  const ordered = [...keys].sort();
  async function acquire(index: number): Promise<T> {
    assertCurrent(options);
    const key = ordered[index];
    if (key) return coordinator.mutate(key, () => acquire(index + 1));
    for (const target of targets) {
      await assertCanonicalParent(target, options);
      if (missing.has(target) && !(await targetMissing(target, options)))
        throw new Error("Missing transaction target appeared during queue acquisition; review is required.");
      if (!keys.has(await queueKey(target, options)))
        throw new Error("Transaction queue identity changed; review is required.");
    }
    assertCurrent(options);
    return action(keys);
  }
  const reserve = coordinator.reserveTargets;
  return reserve ? reserve(ordered, () => acquire(0)) : acquire(0);
}

export async function withMissingTargetQueues<T>(
  targets: readonly string[],
  heldKeys: ReadonlySet<string>,
  options: MutationGuards,
  action: (heldKeys: ReadonlySet<string>) => Promise<T>,
): Promise<T> {
  const unique = [...new Set(targets)];
  const requireAbsent = async () => {
    for (const target of unique) {
      await assertCanonicalParent(target, options);
      if (!(await targetMissing(target, options)))
        throw new Error("Snapshot target changed before destination queue reservation; evidence retained.");
    }
  };
  const keys = unique
    .map((target) => path.resolve(target))
    .filter((key) => !heldKeys.has(key))
    .sort();
  await requireAbsent();
  const combined = new Set([...heldKeys, ...keys]);
  async function acquire(index: number): Promise<T> {
    assertCurrent(options);
    const key = keys[index];
    if (key) return withFileMutationQueue(key, () => acquire(index + 1));
    await requireAbsent();
    assertCurrent(options);
    return action(combined);
  }
  return acquire(0);
}
