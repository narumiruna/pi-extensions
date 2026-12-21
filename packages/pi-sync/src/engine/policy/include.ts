import path from "node:path";
import { isDeniedPath, toPosix } from "../paths.js";
import type { DirectoryScope, Snapshot } from "../snapshot/snapshot-types.js";
import { compileSyncExclude } from "./exclude.js";

export const BUILT_IN_SYNC_ROOTS = [
  "settings.json",
  "keybindings.json",
  "models.json",
  "AGENTS.md",
  "APPEND_SYSTEM.md",
  "skills",
  "prompts",
  "themes",
  "extensions",
] as const;

export const DEFAULT_SYNC_INCLUDE = [...BUILT_IN_SYNC_ROOTS] as const;
export type BuiltInSyncFile = (typeof BUILT_IN_SYNC_ROOTS)[number];
const MAX_SYNC_INCLUDE_ITEMS = 1_024;
const MAX_SYNC_INCLUDE_PATH_BYTES = 4_096;
const MAX_SYNC_INCLUDE_TOTAL_BYTES = 256 * 1_024;

type IncludeUsage = "metadata" | "transfer";

interface IncludePathNode {
  selected?: string;
  descendant?: string;
  children: Map<string, IncludePathNode>;
}

const BUILT_IN_BY_LOWER = new Map<string, BuiltInSyncFile>(
  BUILT_IN_SYNC_ROOTS.map((fileName) => [fileName.toLowerCase(), fileName]),
);
const TOP_LEVEL_FILE_PATHS = new Map<string, string>(
  BUILT_IN_SYNC_ROOTS.filter((fileName) => fileName.includes(".")).map((fileName) => [
    fileName.toLowerCase(),
    fileName,
  ]),
);
const TOP_LEVEL_DIRS = new Set<string>(BUILT_IN_SYNC_ROOTS.filter((fileName) => !fileName.includes(".")));
const RESERVED_TOP_LEVEL_NAMES = new Set<string>([...BUILT_IN_BY_LOWER.keys(), "sessions"]);

export function normalizeSyncInclude(value: unknown, usage: IncludeUsage = "metadata"): string[] {
  if (!Array.isArray(value)) {
    throw new Error("Invalid pi-sync settings: sync.include must be an array.");
  }
  if (value.length > MAX_SYNC_INCLUDE_ITEMS) {
    throw new Error(`Invalid pi-sync settings: sync.include has too many items; limit: ${MAX_SYNC_INCLUDE_ITEMS}.`);
  }
  const result: string[] = [];
  const pathRoot: IncludePathNode = { children: new Map() };
  let totalBytes = 0;
  for (const item of value) {
    if (typeof item !== "string") {
      throw new Error("Invalid pi-sync settings: sync.include items must be strings.");
    }
    const itemBytes = Buffer.byteLength(item, "utf8");
    if (itemBytes > MAX_SYNC_INCLUDE_PATH_BYTES) {
      throw new Error(
        `Invalid pi-sync settings: sync.include item is too long; limit: ${MAX_SYNC_INCLUDE_PATH_BYTES} bytes.`,
      );
    }
    totalBytes += itemBytes;
    if (totalBytes > MAX_SYNC_INCLUDE_TOTAL_BYTES) {
      throw new Error(
        `Invalid pi-sync settings: sync.include is too large; limit: ${MAX_SYNC_INCLUDE_TOTAL_BYTES} bytes.`,
      );
    }
    const trimmed = item.trim();
    const builtIn = BUILT_IN_BY_LOWER.get(trimmed.toLowerCase());
    const normalized = builtIn ?? (trimmed.toLowerCase() === "sessions" ? "sessions" : trimmed);
    if (!builtIn && normalized !== "sessions") validateAgentRelativeInclude(normalized);
    addIncludePath(pathRoot, normalized, usage);
    result.push(normalized);
  }
  return result;
}

function addIncludePath(root: IncludePathNode, source: string, usage: IncludeUsage) {
  const key = source.endsWith("/") ? source.slice(0, -1) : source;
  if (usage === "transfer" && key === ".")
    throw new Error(`Invalid pi-sync settings: sync.include item must be a safe agent-relative path: ${source}`);
  const conflicts = (parent: string) => usage === "transfer" || !parent.endsWith("/");
  let node = root;
  for (const segment of key.toLowerCase().split("/")) {
    if (node.selected && conflicts(node.selected)) throwOverlappingInclude(node.selected, source);
    node.descendant ??= source;
    let child = node.children.get(segment);
    if (!child) {
      child = { children: new Map() };
      node.children.set(segment, child);
    }
    node = child;
  }
  if (node.selected) {
    if (node.selected.endsWith("/") === source.endsWith("/"))
      throw new Error(`Invalid pi-sync settings: duplicate sync.include item: ${source}`);
    throwOverlappingInclude(node.selected, source);
  }
  if (node.descendant && conflicts(source)) throwOverlappingInclude(source, node.descendant);
  node.selected = source;
}

function throwOverlappingInclude(parent: string, child: string): never {
  throw new Error(`Invalid pi-sync settings: overlapping sync.include items are ambiguous: ${parent} and ${child}`);
}

function validateAgentRelativeInclude(value: string) {
  const normalized = toPosix(value);
  const topLevel = normalized.split("/")[0]?.toLowerCase();
  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    path.posix.isAbsolute(normalized) ||
    normalized.includes("\\") ||
    path.posix.normalize(normalized) !== normalized ||
    /[\p{Cc}]/u.test(normalized)
  ) {
    throw new Error(`Invalid pi-sync settings: sync.include item must be a safe agent-relative path: ${value}`);
  }
  if (isDeniedPath(normalized)) {
    throw new Error(`Invalid pi-sync settings: ${value} cannot be synced.`);
  }
  if (topLevel && RESERVED_TOP_LEVEL_NAMES.has(topLevel)) {
    throw new Error(
      `Invalid pi-sync settings: use the canonical ${topLevel} root instead of a nested sync.include path.`,
    );
  }
}

export function sameSyncInclude(left: unknown, right: unknown) {
  const normalizedLeft = normalizeSyncInclude(left);
  const normalizedRight = normalizeSyncInclude(right);
  return (
    normalizedLeft.length === normalizedRight.length &&
    normalizedLeft.every((item, index) => item === normalizedRight[index])
  );
}

export function compareSyncInclude(local: unknown, remote: unknown) {
  const localInclude = normalizeSyncInclude(local);
  const remoteInclude = normalizeSyncInclude(remote);
  const localSet = new Set(localInclude);
  const remoteSet = new Set(remoteInclude);
  return {
    same: sameSyncInclude(localInclude, remoteInclude),
    remoteOnly: remoteInclude.filter((item) => !localSet.has(item)),
    localOnly: localInclude.filter((item) => !remoteSet.has(item)),
  };
}

export function discoverLegacySnapshotInclude(snapshot: Pick<Snapshot, "files">) {
  const builtIns = new Set<BuiltInSyncFile>();
  const custom = new Set<string>();
  let sessions = false;
  for (const file of snapshot.files) {
    const normalized = toPosix(file.path);
    if (
      !normalized ||
      file.path.includes("\\") ||
      normalized.length > 4096 ||
      normalized.startsWith("../") ||
      path.posix.isAbsolute(normalized) ||
      path.posix.normalize(normalized) !== normalized ||
      /[\p{Cc}]/u.test(normalized) ||
      isDeniedPath(normalized)
    ) {
      continue;
    }
    const [topLevel, ...rest] = normalized.split("/");
    if (!topLevel) continue;
    if (topLevel === "sessions" && rest.length > 0) {
      sessions = true;
      continue;
    }
    const builtIn = BUILT_IN_BY_LOWER.get(topLevel.toLowerCase());
    if (
      builtIn &&
      ((TOP_LEVEL_DIRS.has(builtIn) && rest.length > 0) || (!TOP_LEVEL_DIRS.has(builtIn) && rest.length === 0))
    ) {
      builtIns.add(builtIn);
      continue;
    }
    if (isSafeCustomIncludePath(topLevel)) custom.add(topLevel);
  }
  return [
    ...BUILT_IN_SYNC_ROOTS.filter((item) => builtIns.has(item)),
    ...[...custom].sort((left, right) => left.localeCompare(right)),
    ...(sessions ? ["sessions"] : []),
  ];
}

export function syncIncludeSelection(value: unknown, usage: IncludeUsage = "metadata") {
  const include = normalizeSyncInclude(value, usage);
  const builtIns = include.filter((item): item is BuiltInSyncFile => BUILT_IN_BY_LOWER.has(item.toLowerCase()));
  const custom = include.filter((item) => item !== "sessions" && !BUILT_IN_BY_LOWER.has(item.toLowerCase()));
  return { include, builtIns, custom, sessions: include.includes("sessions") };
}

export function customIncludePathsByLower(value: unknown) {
  return new Map(syncIncludeSelection(value).custom.map((relativePath) => [relativePath.toLowerCase(), relativePath]));
}

export interface SyncSelectionConfig extends DirectoryScope {
  include?: unknown;
  exclude?: unknown;
  syncFiles?: unknown;
  syncSessions?: boolean;
  extraFiles?: unknown;
}

export function includeFromSelectionConfig(config: SyncSelectionConfig) {
  if (config.include !== undefined) return normalizeSyncInclude(config.include);
  if (config.scope === "agent-directory") return [];
  return [
    ...normalizeSyncFiles(config.syncFiles),
    ...normalizeExtraFiles(config.extraFiles),
    ...(config.syncSessions ? ["sessions"] : []),
  ];
}

export function syncSelectionHasContent(config: SyncSelectionConfig) {
  return config.scope === "agent-directory" || includeFromSelectionConfig(config).length > 0;
}

export function configuredIncludeMatcher(config: SyncSelectionConfig) {
  const selection = syncIncludeSelection(includeFromSelectionConfig(config), "transfer");
  const custom = selection.custom.map((item) => item.toLowerCase());
  const excluded = compileSyncExclude(config.exclude);
  return (relativePath: string) => {
    const normalized = toPosix(relativePath);
    if (normalized.endsWith("/") || excluded(normalized)) return false;
    if (normalized.startsWith("sessions/")) return selection.sessions;
    const lower = normalized.toLowerCase();
    const slash = normalized.indexOf("/");
    if (slash === -1) {
      const builtIn = BUILT_IN_BY_LOWER.get(lower);
      if (builtIn) return selection.builtIns.includes(builtIn) && !TOP_LEVEL_DIRS.has(builtIn);
    } else {
      const topLevel = normalized.slice(0, slash);
      if (selection.builtIns.includes(topLevel as BuiltInSyncFile) && TOP_LEVEL_DIRS.has(topLevel)) return true;
    }
    return custom.some((key) =>
      key.endsWith("/") ? lower.startsWith(key) : lower === key || lower.startsWith(`${key}/`),
    );
  };
}

export function canonicalSnapshotPathForConfig(relativePath: string, includePaths: Map<string, string>) {
  const normalized = toPosix(relativePath);
  const lower = normalized.toLowerCase();
  return TOP_LEVEL_FILE_PATHS.get(lower) ?? includePaths.get(lower) ?? normalized;
}

export function isPreservableUnmanagedSnapshotPath(relativePath: string) {
  const normalized = toPosix(relativePath);
  if (!normalized || isDeniedPath(normalized)) return false;
  if (normalized.startsWith("sessions/")) return normalized.endsWith(".jsonl");
  if (!normalized.includes("/")) {
    const lower = normalized.toLowerCase();
    return TOP_LEVEL_FILE_PATHS.has(lower) || !RESERVED_TOP_LEVEL_NAMES.has(lower);
  }
  return true;
}

export function isSafeCustomIncludePath(relativePath: string) {
  try {
    validateAgentRelativeInclude(relativePath);
    return true;
  } catch {
    return false;
  }
}

export function isBuiltInTopLevelFile(fileName: string) {
  return TOP_LEVEL_FILE_PATHS.has(path.posix.basename(fileName).toLowerCase());
}

export function normalizeSyncFiles(value: unknown): BuiltInSyncFile[] {
  if (value === undefined) return [...DEFAULT_SYNC_INCLUDE];
  if (Array.isArray(value)) {
    return normalizeSyncInclude(value).filter((item): item is BuiltInSyncFile =>
      BUILT_IN_BY_LOWER.has(item.toLowerCase()),
    );
  }
  throw new Error("Invalid pi-sync settings: expected an include array.");
}

export function normalizeExtraFiles(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && isSafeCustomIncludePath(item));
}

export const extraFilePathsByLower = customIncludePathsByLower;
export const isSafeExtraFileName = isSafeCustomIncludePath;
export const selectedSyncFileSet = (value: unknown) => new Set(normalizeSyncFiles(value));
