import { indexMergeFiles, validateMergePath } from "../policy/merge-files.js";
import { collidingPaths, mergePathIdentity } from "../policy/path-identity.js";
import type { SnapshotFile } from "../snapshot/snapshot-types.js";

export type FileVersion = SnapshotFile | undefined;
export type FileMergeDecision =
  | { kind: "accepted"; path: string; source: "equal" | "local" | "remote" | "merged"; file: FileVersion }
  | { kind: "conflict"; path: string; reason: "both-changed" | "protected-session" | "path-collision" };

export type FileMergePlan =
  | { kind: "review"; reason: "missing-baseline" | "selection-changed" }
  | { kind: "planned"; decisions: FileMergeDecision[]; conflicts: Extract<FileMergeDecision, { kind: "conflict" }>[] };

export interface FileMergeInput {
  baseline: Readonly<Record<string, string>> | undefined;
  local: readonly SnapshotFile[];
  remote: readonly SnapshotFile[];
  selectionCompatible: boolean;
  protectedPaths?: ReadonlySet<string>;
}

export function planFileMerge(input: FileMergeInput): FileMergePlan {
  if (!input.selectionCompatible) return { kind: "review", reason: "selection-changed" };
  if (input.baseline === undefined) return { kind: "review", reason: "missing-baseline" };
  const local = indexMergeFiles(input.local, process.platform);
  const remote = indexMergeFiles(input.remote, process.platform);
  const baseline = input.baseline;
  for (const [filePath, hash] of Object.entries(baseline)) {
    validateMergePath(filePath, process.platform);
    if (!/^[a-f0-9]{64}$/u.test(hash)) throw new Error("Invalid merge baseline hash.");
  }
  const paths = [...new Set([...Object.keys(baseline), ...local.keys(), ...remote.keys()])].sort();
  const collisions = collidingPaths(paths);
  const protectedKeys = new Set([...(input.protectedPaths ?? [])].map(mergePathIdentity));
  const decisions: FileMergeDecision[] = paths.map((filePath) => {
    if (collisions.has(filePath)) return { kind: "conflict", path: filePath, reason: "path-collision" };
    const left = local.get(filePath);
    const right = remote.get(filePath);
    const ancestor = Object.hasOwn(baseline, filePath) ? baseline[filePath] : undefined;
    let source: "equal" | "local" | "remote";
    let file: FileVersion;
    if (left?.sha256 === right?.sha256) {
      source = "equal";
      file = left;
    } else if (right?.sha256 === ancestor) {
      source = "local";
      file = left;
    } else if (left?.sha256 === ancestor) {
      source = "remote";
      file = right;
    } else {
      return { kind: "conflict", path: filePath, reason: "both-changed" };
    }
    if (source === "remote" && protectedKeys.has(mergePathIdentity(filePath))) {
      return { kind: "conflict", path: filePath, reason: "protected-session" };
    }
    return { kind: "accepted", path: filePath, source, file };
  });
  return {
    kind: "planned",
    decisions,
    conflicts: decisions.filter((decision) => decision.kind === "conflict"),
  };
}
