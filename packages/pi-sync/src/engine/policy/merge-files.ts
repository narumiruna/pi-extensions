import { createHash } from "node:crypto";
import path from "node:path";
import { isDeniedPath } from "../paths.js";
import type { SnapshotFile } from "../snapshot/snapshot-types.js";
import { collidingPaths } from "./path-identity.js";

export function indexMergeFiles(files: readonly SnapshotFile[], platform: NodeJS.Platform) {
  const result = new Map<string, SnapshotFile>();
  for (const file of files) {
    validateMergePath(file.path, platform);
    if (result.has(file.path)) throw new Error("Duplicate merge path.");
    if (
      !/^[A-Za-z0-9+/]*={0,2}$/u.test(file.contentBase64) ||
      file.contentBase64.length % 4 !== 0 ||
      Buffer.from(file.contentBase64, "base64").toString("base64") !== file.contentBase64 ||
      createHash("sha256").update(Buffer.from(file.contentBase64, "base64")).digest("hex") !== file.sha256
    ) {
      throw new Error("Invalid merge file content or checksum.");
    }
    result.set(file.path, file);
  }
  return result;
}

export function validateMergePath(filePath: string, platform: NodeJS.Platform) {
  if (
    !filePath ||
    filePath === "." ||
    filePath === ".." ||
    filePath.startsWith("../") ||
    path.posix.isAbsolute(filePath) ||
    filePath.includes("\\") ||
    (platform === "win32" &&
      (/[<>:"|?*]/u.test(filePath) ||
        [...filePath].some((character) => character.charCodeAt(0) <= 31) ||
        filePath
          .split("/")
          .some(
            (segment) => /[ .]$/u.test(segment) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(segment),
          ))) ||
    path.posix.normalize(filePath) !== filePath ||
    filePath.includes("\0") ||
    /\p{Cs}/u.test(filePath) ||
    isDeniedPath(filePath) ||
    (filePath.startsWith("sessions/") && !filePath.endsWith(".jsonl"))
  ) {
    throw new Error("Unsafe merge path.");
  }
}

export function validatedMergeCollisions(files: readonly SnapshotFile[], platform: NodeJS.Platform) {
  return collidingPaths([...indexMergeFiles(files, platform).keys()]);
}
