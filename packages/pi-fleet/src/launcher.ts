import { randomBytes } from "node:crypto";
import { lstat, open, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { PiInvocation } from "./pi-invocation.js";

export interface PiLauncher {
  path: string;
  command: string;
  cleanup(): Promise<void>;
}

export async function createPiLauncher(
  invocation: PiInvocation,
  directory: string,
  embeddedEnvironment?: Readonly<Record<string, string>>,
  cwd?: string,
): Promise<PiLauncher> {
  await assertPrivateDirectory(directory);
  const launcherPath = join(directory, `launch-${randomBytes(8).toString("hex")}.sh`);
  assertInside(directory, launcherPath);
  const command = [invocation.command, ...invocation.args];
  for (const value of command) {
    if (value.includes("\0")) throw new Error("Pi Fleet launcher argument contains a NUL byte");
  }
  const environment = validateEmbeddedEnvironment({ ...embeddedEnvironment, ...invocation.environment });
  const setup = environment.map(([key, value]) => `export ${key}=${quoteShell(value)}`);
  if (cwd !== undefined) {
    if (!isAbsolute(cwd) || cwd.includes("\0")) throw new Error("Pi Fleet launcher working directory is invalid");
    setup.unshift(`cd ${quoteShell(cwd)} || exit 1`);
  }
  if (embeddedEnvironment && Object.keys(embeddedEnvironment).length > 0) {
    setup.unshift(`rm -f ${quoteShell(launcherPath)} || exit 1`);
  }
  const source = ["#!/bin/sh", ...setup, `exec ${command.map(quoteShell).join(" ")}`, ""].join("\n");
  const handle = await open(launcherPath, "wx", 0o700);
  try {
    await handle.writeFile(source, "utf8");
    await handle.sync();
    await handle.chmod(0o700);
    await handle.close();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(launcherPath, { force: true }).catch(() => undefined);
    throw error;
  }
  let cleaned = false;
  return {
    path: launcherPath,
    command: launcherPath,
    async cleanup() {
      if (cleaned) return;
      cleaned = true;
      assertInside(directory, launcherPath);
      await rm(launcherPath, { force: true });
    },
  };
}

function validateEmbeddedEnvironment(
  environment: Readonly<Record<string, string>> | undefined,
): Array<readonly [string, string]> {
  const entries = Object.entries(environment ?? {}).sort(([left], [right]) => left.localeCompare(right));
  let bytes = 0;
  for (const [key, value] of entries) {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/u.test(key) || value.includes("\0")) {
      throw new Error("Pi Fleet launch environment is invalid");
    }
    bytes += Buffer.byteLength(key) + Buffer.byteLength(value) + 1;
  }
  if (bytes > 24 * 1024) throw new Error("Pi Fleet launch environment is too large");
  return entries;
}

export function quoteShell(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

async function assertPrivateDirectory(path: string): Promise<void> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error("Pi Fleet launcher directory is invalid");
  }
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) {
    throw new Error("Pi Fleet launcher directory has another owner");
  }
  if ((info.mode & 0o777) !== 0o700) {
    throw new Error("Pi Fleet launcher directory permissions are not private");
  }
}

function assertInside(parent: string, candidate: string): void {
  const rel = relative(resolve(parent), resolve(candidate));
  if (!rel || rel === ".." || rel.startsWith("../")) {
    throw new Error("Pi Fleet launcher path escapes its runtime directory");
  }
}
