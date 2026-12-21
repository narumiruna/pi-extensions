import { isDeniedPath } from "../paths.js";
import { compilePathRules, compileSyncExclude, normalizeSyncExclude } from "./exclude.js";
import { configuredIncludeMatcher, includeFromSelectionConfig, type SyncSelectionConfig } from "./include.js";

export function normalizeDirectoryRules(value: unknown): string[] {
  return normalizeSyncExclude(
    Array.isArray(value)
      ? value.map((rule: unknown) => (typeof rule === "string" ? rule.replace(/(?<!\/)\/(?= *$)/u, "") : rule))
      : value,
  );
}

export function syncDirectoryPolicyKey(config: SyncSelectionConfig) {
  if (config.scope !== "agent-directory") return undefined;
  return JSON.stringify([
    config.scope,
    includeFromSelectionConfig(config).includes("sessions"),
    normalizeDirectoryRules(config.exclude).map((rule) => rule.toLowerCase()),
    normalizeDirectoryRules(config.reinclude).map((rule) => rule.toLowerCase()),
  ]);
}

const DIRECTORY_SCOPE_LOCAL_ROOTS = new Set([
  "auth.json",
  "auth.json.lock",
  "trust.json",
  "trust.json.lock",
  "settings.json.lock",
  "models-store.json",
  "models-store.json.lock",
  "crashes.json",
  "pi-debug.log",
]);

function hasControlCharacter(value: string) {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}

function isProtectedDirectoryPath(relativePath: string) {
  if (Buffer.byteLength(relativePath, "utf8") > 4_096) return true;
  const segments = relativePath.split("/");
  const root = segments[0]?.toLowerCase();
  if (
    segments.some(
      (segment) =>
        !segment || /[. ]$/u.test(segment) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(segment),
    ) ||
    /[\\<>:"|?*]/u.test(relativePath) ||
    hasControlCharacter(relativePath) ||
    (root === "sessions" && segments[0] !== "sessions") ||
    (root === "settings.json" && relativePath !== "settings.json") ||
    (root !== undefined && DIRECTORY_SCOPE_LOCAL_ROOTS.has(root))
  )
    return true;
  for (let ancestor = relativePath; ancestor; ) {
    if (isDeniedPath(ancestor)) return true;
    const slash = ancestor.lastIndexOf("/");
    if (slash < 0) break;
    ancestor = ancestor.slice(0, slash);
  }
  return false;
}

function compileDirectoryPolicy(config: SyncSelectionConfig) {
  const excluded = compilePathRules(normalizeDirectoryRules(config.exclude));
  const restored = compilePathRules(normalizeDirectoryRules(config.reinclude));
  const sessions = includeFromSelectionConfig(config).includes("sessions");
  const blocked = (relativePath: string) =>
    isProtectedDirectoryPath(relativePath) || (!sessions && /^sessions(?:\/|$)/iu.test(relativePath));
  return {
    excludes: (relativePath: string) =>
      blocked(relativePath) || (excluded.matches(relativePath) && !restored.matches(relativePath)),
    descends: (relativePath: string) =>
      !blocked(relativePath) &&
      (!excluded.matches(relativePath) || restored.matches(relativePath) || restored.mayMatchBelow(relativePath)),
  };
}

export const MAX_AGENT_DIRECTORY_ENTRIES = 65_536;
export const MAX_AGENT_DIRECTORY_FILES = 16_384;

export function assertAgentDirectoryPathLayout(files: Iterable<string>) {
  const prefixes = new Map<string, { spelling: string; file: boolean }>();
  let count = 0;
  for (const file of files) {
    if (++count > MAX_AGENT_DIRECTORY_FILES) throw new Error("Agent-directory snapshot exceeds the file bound.");
    for (let end = file.indexOf("/"); ; end = file.indexOf("/", end + 1)) {
      const spelling = end === -1 ? file : file.slice(0, end);
      const portable = spelling.normalize("NFC").toLowerCase();
      const known = prefixes.get(portable);
      if (known && (known.spelling !== spelling || known.file || end === -1))
        throw new Error("Agent-directory snapshot has conflicting portable paths.");
      if (!known) {
        if (prefixes.size >= MAX_AGENT_DIRECTORY_ENTRIES)
          throw new Error("Agent-directory snapshot exceeds the path bound.");
        prefixes.set(portable, { spelling, file: end === -1 });
      }
      if (end === -1) break;
    }
  }
}

export function compileSyncPolicyExclude(config: SyncSelectionConfig) {
  return config.scope === "agent-directory"
    ? compileDirectoryPolicy(config).excludes
    : compileSyncExclude(config.exclude);
}

export function compileSyncPolicyTraversal(config: SyncSelectionConfig) {
  if (config.scope === "agent-directory") return compileDirectoryPolicy(config).descends;
  const excludes = compileSyncExclude(config.exclude);
  return (relativePath: string) => !excludes(relativePath);
}

export function syncSessionsSelected(config: SyncSelectionConfig) {
  return includeFromSelectionConfig(config).includes("sessions") && compileSyncPolicyTraversal(config)("sessions");
}

export function isConfiguredSnapshotPath(
  relativePath: string,
  config: SyncSelectionConfig,
  _legacyExtraFiles?: Set<string>,
) {
  return configuredSnapshotPathMatcher(config)(relativePath);
}

export function configuredSnapshotPathMatcher(config: SyncSelectionConfig) {
  if (config.scope === "agent-directory") {
    const excluded = compileSyncPolicyExclude(config);
    return (relativePath: string) =>
      !excluded(relativePath) &&
      relativePath !== "sessions" &&
      (!relativePath.startsWith("sessions/") || relativePath.endsWith(".jsonl"));
  }
  return configuredIncludeMatcher(config);
}
