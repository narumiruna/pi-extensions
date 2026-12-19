import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { promisify } from "node:util";

export async function repositoryChannel(cwd: string, signal?: AbortSignal): Promise<string | undefined> {
  try {
    const env = { ...process.env };
    for (const key of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE"]) delete env[key];
    const { stdout } = await promisify(execFile)("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd,
      env,
      timeout: 1500,
      maxBuffer: 8192,
      signal,
    });
    const common = await realpath(stdout.replace(/\r?\n$/u, ""));
    const root = basename(common) === ".git" ? dirname(common) : common;
    const name =
      basename(root)
        .replace(/[^\w.-]+/gu, "-")
        .slice(0, 64) || "repo";
    const identity = createHash("sha256").update(common).digest("hex").slice(0, 16);
    return `${name}~${identity}`;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}
