import { createHash, randomUUID } from "node:crypto";
import { constants, lstatSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
export interface RuntimePaths {
  root: string;
  directory: string;
}
export function canonicalRootGuard(root: string) {
  const identity = lstatSync(root);
  return () => {
    const current = lstatSync(root);
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.dev !== identity.dev ||
      current.ino !== identity.ino ||
      realpathSync(root) !== root
    )
      throw new Error("Canonical agent root changed; work stopped and recovery evidence retained.");
  };
}
export async function runtimePaths(root: string): Promise<RuntimePaths> {
  const canonical = await fs.realpath(path.resolve(root));
  const hash = createHash("sha256").update(canonical).digest("hex");
  const user = process.getuid?.() ?? createHash("sha256").update(os.homedir()).digest("hex").slice(0, 12);
  const base = process.platform === "win32" ? path.join(os.homedir(), "AppData", "Local") : "/tmp";
  return { root: canonical, directory: path.join(base, `pi-sync-presence-${user}`, hash) };
}
export async function privateDirectory(directory: string) {
  const parent = path.dirname(directory);
  if (parent !== path.dirname(parent) && path.basename(parent).startsWith("pi-sync-presence-"))
    await privateDirectory(parent);
  try {
    await fs.mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = await fs.lstat(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (process.getuid && stat.uid !== process.getuid()) ||
    (process.platform !== "win32" && (stat.mode & 0o077) !== 0)
  )
    throw new Error("Unsafe Pi Sync runtime directory.");
}
type ProcessIdentity = { pid: number; birth?: string };
const birthPattern =
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}:([1-9][0-9]{0,9})\.([1-9][0-9]{0,9}):(0|[1-9][0-9]{0,19})$/u;
export function validBirth(value: unknown): value is string {
  const fields = typeof value === "string" && birthPattern.exec(value);
  return (
    !!fields &&
    Number(fields[1]) <= 0xffff_ffff &&
    Number(fields[2]) <= 0xffff_ffff &&
    BigInt(fields[3]) <= 0xffff_ffff_ffff_ffffn
  );
}
export async function readPrivateRecord(file: string, description: string): Promise<unknown> {
  let handle: fs.FileHandle | undefined;
  try {
    const before = await fs.lstat(file);
    if (
      !before.isFile() ||
      before.nlink !== 1 ||
      before.isSymbolicLink() ||
      before.size > 8192 ||
      (process.getuid && before.uid !== process.getuid()) ||
      (process.platform !== "win32" && (before.mode & 0o077) !== 0)
    )
      throw new Error(`Unsafe ${description} file.`);
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = await handle.stat();
    if (before.dev !== opened.dev || before.ino !== opened.ino || before.size !== opened.size)
      throw new Error(`The ${description} changed while opening.`);
    const bytes = Buffer.alloc(8193);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== before.size) throw new Error(`The ${description} changed while reading.`);
    return JSON.parse(bytes.toString("utf8", 0, bytesRead));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  } finally {
    await handle?.close();
  }
}
export class UnverifiedProcessError extends Error {}

export function processExists(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw new UnverifiedProcessError("Cannot verify Pi process presence.");
  }
}
async function readPidNamespace() {
  const scope = await fs.readlink("/proc/self/ns/pid");
  return /^pid:\[([0-9]+)\]$/u.exec(scope)?.[1];
}

export async function readProcessBirth(pid: number): Promise<string | undefined> {
  if (process.platform !== "linux") return;
  try {
    const [status, pidNamespace, timeScope, boot, stat] = await Promise.all([
      fs.readFile("/proc/self/status", "utf8"),
      readPidNamespace(),
      fs.readlink("/proc/self/ns/time"),
      fs.readFile("/proc/sys/kernel/random/boot_id", "utf8"),
      fs.readFile(`/proc/${pid}/stat`, "utf8"),
    ]);
    if (/^NSpid:[\t ]+([0-9]+)[\t ]*$/mu.exec(status)?.[1] !== String(process.pid)) return;
    const timeNamespace = /^time:\[([0-9]+)\]$/u.exec(timeScope)?.[1];
    if (pidNamespace === undefined || timeNamespace === undefined || !stat.startsWith(`${pid} (`)) return;
    const end = stat.lastIndexOf(") ");
    if (end < String(pid).length + 2) return;
    const ticks = stat
      .slice(end + 2)
      .trim()
      .split(/\s+/u)[19];
    const birth = `${boot.trim()}:${pidNamespace}.${timeNamespace}:${ticks}`;
    if (validBirth(birth)) return birth;
  } catch {}
}
export async function processExited({ pid, birth }: ProcessIdentity): Promise<boolean> {
  const exists = processExists(pid);
  if (birth === undefined) return !exists;
  const namespaces = birth.split(":")[1];
  if (process.platform === "linux" && validBirth(birth)) {
    if (!exists) {
      if ((await readPidNamespace().catch(() => undefined)) === namespaces.split(".")[0]) return true;
    } else {
      const current = await readProcessBirth(pid);
      if (current && current.split(":")[1] === namespaces) return current !== birth;
    }
  }
  throw new UnverifiedProcessError("Cannot verify Pi process identity.");
}
export async function publishPrivateRecord(paths: RuntimePaths, file: string, value: object) {
  const temporary = path.join(paths.directory, `.${randomUUID()}.json`);
  const handle = await fs.open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value));
    await handle.sync();
    await handle.close();
    await fs.rename(temporary, file);
  } finally {
    await handle.close().catch(() => {});
    await fs.rm(temporary, { force: true });
  }
}
