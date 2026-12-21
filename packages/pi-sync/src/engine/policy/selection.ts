import { DEBUG_LOG_FILENAME, isDebugLogPath } from "../paths.js";
import { retiredIgnorePolicy } from "../settings/retired-ignore-policy.js";
import type { DirectoryScope, Snapshot, SnapshotSelection } from "../snapshot/snapshot-types.js";
import { normalizeDirectoryRules, syncDirectoryPolicyKey } from "./directory.js";
import { normalizeSyncExclude, sameSyncExclude } from "./exclude.js";
import { compareSyncInclude, discoverLegacySnapshotInclude, normalizeSyncInclude } from "./include.js";

export function portableSnapshotSelection(value: unknown): SnapshotSelection {
  if (typeof value === "object" && value !== null && "version" in value && value.version === 4)
    throw retiredIgnorePolicy("snapshot");
  const selection = value as Partial<SnapshotSelection> | null;
  if (selection && typeof selection === "object" && !Array.isArray(selection) && selection.version === 3) {
    if (
      selection.scope !== "agent-directory" ||
      !Array.isArray(selection.exclude) ||
      !Array.isArray(selection.reinclude) ||
      Object.keys(selection).some((key) => !["version", "scope", "include", "exclude", "reinclude"].includes(key))
    )
      throw new Error("Invalid agent-directory snapshot policy.");
    return directorySelection(selection.include, selection.exclude, selection.reinclude);
  }
  if (
    !selection ||
    typeof selection !== "object" ||
    Array.isArray(selection) ||
    (selection.version !== 1 && selection.version !== 2) ||
    !Object.hasOwn(selection, "include") ||
    (selection.version === 2 && !Object.hasOwn(selection, "exclude")) ||
    Object.keys(selection).some(
      (key) => key !== "version" && key !== "include" && !(selection.version === 2 && key === "exclude"),
    )
  )
    throw new Error("Invalid snapshot selection policy.");
  const include = normalizeSyncInclude(selection.include);
  if (selection.version === 1) return { version: 1, include };
  if (!Array.isArray(selection.exclude)) throw new Error("Invalid snapshot exclude policy.");
  return { version: 2, include, exclude: normalizeSyncExclude(selection.exclude) };
}

export function snapshotSelectionInclude(snapshot: Pick<Snapshot, "selection">) {
  return snapshot.selection === undefined ? undefined : portableSnapshotSelection(snapshot.selection).include;
}

export function snapshotSelectionExclude(snapshot: Pick<Snapshot, "selection">) {
  return snapshot.selection === undefined ? undefined : portableSnapshotSelection(snapshot.selection).exclude;
}

function directorySelection(include: unknown, exclude: unknown, reinclude: unknown): SnapshotSelection {
  const normalized = normalizeSyncInclude(include);
  if (normalized.some((root) => root !== "sessions"))
    throw new Error("Agent-directory snapshots only use include metadata for explicit session selection.");
  return {
    version: 3,
    scope: "agent-directory",
    include: normalized,
    exclude: normalizeDirectoryRules(exclude),
    reinclude: normalizeDirectoryRules(reinclude),
  };
}

export function selectionForSnapshot(
  include: unknown,
  exclude?: unknown,
  directory?: DirectoryScope,
): SnapshotSelection {
  if (directory?.scope === "agent-directory") return directorySelection(include, exclude, directory.reinclude);
  const normalized = normalizeSyncInclude(include);
  return exclude === undefined
    ? { version: 1, include: normalized }
    : { version: 2, include: normalized, exclude: normalizeSyncExclude(exclude) };
}

export function sameSnapshotSelection(left: SnapshotSelection | undefined, right: SnapshotSelection | undefined) {
  return (
    JSON.stringify(left === undefined ? null : portableSnapshotSelection(left)) ===
    JSON.stringify(right === undefined ? null : portableSnapshotSelection(right))
  );
}

export function validateSnapshotSelection(snapshot: Pick<Snapshot, "version" | "selection">) {
  requireLegacyTransferPolicy(snapshot);
  const selection = snapshot.selection === undefined ? undefined : portableSnapshotSelection(snapshot.selection);
  if ((snapshot.version === 4) !== (selection?.version === 2))
    throw new Error("Exclude policy requires snapshot version 4 and selection version 2.");
  if ((snapshot.version === 5) !== (selection?.version === 3))
    throw new Error("Agent-directory policy requires snapshot version 5 and selection version 3.");
}

export function assertSnapshotPathExcludesDebugLog(filePath: unknown) {
  if (typeof filePath === "string" && isDebugLogPath(filePath))
    throw new Error(
      `Snapshot contains the local-only ${DEBUG_LOG_FILENAME}. Review the old snapshot before retrying sync.`,
    );
}

export function assertSnapshotExcludesDebugLog(snapshot: Pick<Snapshot, "files">) {
  for (const file of snapshot.files) assertSnapshotPathExcludesDebugLog(file?.path);
}

export function requireLegacyTransferPolicy(snapshot: Partial<Pick<Snapshot, "version" | "selection">>) {
  const selectionVersion: unknown = snapshot.selection?.version;
  if (
    snapshot.version === 6 ||
    snapshot.version === 7 ||
    selectionVersion === 4 ||
    Object.hasOwn(snapshot, "ignoreRules")
  )
    throw retiredIgnorePolicy("snapshot");
}

export type RemoteSelectionState =
  | { kind: "legacy"; discovered: string[] }
  | ({ kind: "same"; include: string[]; exclude?: string[] } & DirectoryScope)
  | ({
      kind: "different";
      include: string[];
      exclude?: string[];
      remoteOnly: string[];
      localOnly: string[];
      excludeChanged?: boolean;
    } & DirectoryScope);

export function inspectRemoteSelection(
  localInclude: unknown,
  snapshot: Pick<Snapshot, "selection" | "files">,
  localExclude?: unknown,
  directory?: DirectoryScope,
): RemoteSelectionState {
  const selection = snapshot.selection === undefined ? undefined : portableSnapshotSelection(snapshot.selection);
  if (!selection && !directory?.scope) return { kind: "legacy", discovered: discoverLegacySnapshotInclude(snapshot) };
  const remoteInclude = selection?.include ?? discoverLegacySnapshotInclude(snapshot);
  const exclude = selection?.exclude;
  const comparison = compareSyncInclude(localInclude, remoteInclude);
  const rules = {
    ...(exclude === undefined ? {} : { exclude }),
    ...(selection?.scope ? { scope: selection.scope, reinclude: selection.reinclude } : {}),
  };
  const directoryKey = syncDirectoryPolicyKey({ include: localInclude, exclude: localExclude, ...directory });
  const sameDirectoryPolicy = directoryKey === syncDirectoryPolicyKey({ include: remoteInclude, ...rules });
  const sameExclusions =
    directoryKey !== undefined
      ? sameSyncExclude(normalizeDirectoryRules(localExclude), exclude)
      : sameSyncExclude(localExclude, exclude);
  return comparison.same && sameExclusions && sameDirectoryPolicy
    ? { kind: "same", include: remoteInclude, ...rules }
    : {
        kind: "different",
        include: remoteInclude,
        ...comparison,
        ...rules,
        ...(!sameExclusions ? { excludeChanged: true } : {}),
      };
}
