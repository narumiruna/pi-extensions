import path from "node:path";

export const DEBUG_LOG_FILENAME = "pi-sync.log";

export function localDebugLogName(relativePath: string): string | undefined {
  const root = relativePath.split(/[/\\:]/u, 1)[0].toLowerCase();
  return [DEBUG_LOG_FILENAME, "pi-fleet.log"].find(
    (filename) => root.startsWith(filename) && /^[ .]*$/u.test(root.slice(filename.length)),
  );
}

export function isDeniedPath(relativePath: string) {
  const normalized = toPosix(relativePath);
  const lower = normalized.toLowerCase();
  const segments = lower.split("/");
  const base = path.posix.basename(lower);
  return (
    localDebugLogName(normalized) !== undefined ||
    segments.includes("node_modules") ||
    segments.includes(".git") ||
    segments.includes(".pisync") ||
    segments.includes("pi-sync") ||
    segments.includes(".pi-sync-state-migration.lock") ||
    base === ".env" ||
    base.startsWith(".env.") ||
    base.endsWith(".env") ||
    base.includes("secret") ||
    base.includes("token") ||
    base === "pi-sync.json" ||
    base.startsWith("pi-sync.json.") ||
    base.startsWith(".pi-sync.json.") ||
    base === "pi-sync.local.json" ||
    base.startsWith("pi-sync.local.json.") ||
    base.startsWith(".pi-sync.local.json.")
  );
}

export function isPathInside(parent: string, child: string) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function safeJoin(root: string, relativePath: string) {
  const target = path.resolve(root, relativePath);
  assertWithinRoot(root, target, relativePath);
  return target;
}

export function assertWithinRoot(root: string, target: string, label = target) {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Unsafe path in snapshot: ${label}`);
  }
}

export function encodeKey(key: string) {
  return key
    .split("/")
    .map(encodeURIComponent)
    .join("/")
    .replace(/[!'()*]/gu, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function posixJoin(...parts: string[]) {
  return parts
    .map((part) => trimSlashes(part))
    .filter(Boolean)
    .join("/");
}

export function parentPaths(relativePath: string) {
  const results: string[] = [];
  let index = relativePath.lastIndexOf("/");
  while (index > 0) {
    results.push(relativePath.slice(0, index));
    index = relativePath.lastIndexOf("/", index - 1);
  }
  return results;
}

export function toPosix(value: string) {
  return value.split(path.sep).join("/");
}

function trimSlashes(value: string) {
  return value.replace(/^\/+|\/+$/g, "");
}

export function safeName(value: string) {
  return value.replace(/[^A-Za-z0-9._-]/g, "_");
}
