import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { record } from "../engine/record.js";
import {
  canonicalRootGuard,
  privateDirectory,
  processExited,
  publishPrivateRecord,
  type RuntimePaths,
  readPrivateRecord,
  readProcessBirth,
  runtimePaths,
  UnverifiedProcessError,
  validBirth,
} from "./identity.js";
import { withCleanup } from "./lifecycle.js";

interface Owner {
  version: 1;
  root: string;
  pid: number;
  birth?: string;
  id: string;
}

interface Presence extends Owner {
  files: string[];
  pending?: string;
}

const invalid = () =>
  new Error(
    "Cannot verify Pi session presence; keep the private records and retry after closing or reloading the other Pi sessions.",
  );
function assertNoPeer(otherProcess: boolean) {
  if (otherProcess)
    throw new Error("Another Pi process uses this agent directory. Close it before writing local sync files.");
}

const recordName = /^presence-[\da-f-]{36}\.json$/u;
const markerName = "session-write.json";

function owner(value: unknown, root: string): value is Owner & Record<string, unknown> {
  return (
    record(value) &&
    value.version === 1 &&
    value.root === root &&
    typeof value.id === "string" &&
    /^[\da-f-]{36}$/u.test(value.id) &&
    typeof value.pid === "number" &&
    Number.isSafeInteger(value.pid) &&
    value.pid > 0 &&
    value.pid <= 2_147_483_647 &&
    (value.birth === undefined || validBirth(value.birth))
  );
}

function validPath(value: unknown): value is string {
  return typeof value === "string" && value.length <= 4096 && !value.includes("\0") && path.isAbsolute(value);
}

async function readMarker(paths: RuntimePaths) {
  const value = await readPrivateRecord(path.join(paths.directory, markerName), "Pi session write marker");
  if (value === undefined) return;
  if (!owner(value, paths.root)) throw invalid();
  return value;
}

async function newOwner(paths: RuntimePaths): Promise<Owner> {
  return {
    version: 1,
    root: paths.root,
    id: randomUUID(),
    pid: process.pid,
    birth: await readProcessBirth(process.pid),
  };
}

async function canonicalPath(file: string) {
  if (!validPath(file)) throw invalid();
  const missing: string[] = [];
  for (let current = path.resolve(file); ; current = path.dirname(current)) {
    try {
      return path.join(await fs.realpath(current), ...missing.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || current === path.dirname(current)) throw error;
      missing.push(path.basename(current));
    }
  }
}

function directoryGuard(paths: RuntimePaths) {
  const assertRoot = canonicalRootGuard(paths.root);
  const canonicalDirectory = realpathSync(paths.directory);
  const assertDirectory = canonicalRootGuard(canonicalDirectory);
  return () => {
    assertRoot();
    assertDirectory();
    const stat = lstatSync(paths.directory);
    if (
      !stat.isDirectory() ||
      realpathSync(paths.directory) !== canonicalDirectory ||
      (process.getuid && stat.uid !== process.getuid()) ||
      (process.platform !== "win32" && stat.mode & 0o077)
    )
      throw invalid();
  };
}

export interface SessionPresence {
  publish(files: readonly string[], pending: string | undefined, signal?: AbortSignal): Promise<void>;
}

export async function createSessionPresence(root: string): Promise<SessionPresence> {
  const paths = await runtimePaths(root);
  await privateDirectory(paths.directory);
  const assertLocation = directoryGuard(paths);
  await readPresence(paths, "observe");
  assertLocation();
  const identity = await newOwner(paths);
  const file = path.join(paths.directory, `presence-${identity.id}.json`);
  let tail: Promise<unknown> = Promise.resolve();
  return {
    publish(files, pending, signal) {
      const publish = tail.then(async () => {
        signal?.throwIfAborted();
        const targets = [...new Set(await Promise.all(files.map(canonicalPath)))];
        const pendingRoot = pending === undefined ? undefined : await canonicalPath(pending);
        const value: Presence = { ...identity, files: targets, pending: pendingRoot };
        if (targets.length > 2 || Buffer.byteLength(JSON.stringify(value)) > 8192) throw invalid();
        assertLocation();
        signal?.throwIfAborted();
        await publishPrivateRecord(paths, file, value);
        while (true) {
          assertLocation();
          signal?.throwIfAborted();
          const writer = await readMarker(paths);
          if (!writer || (await processExited(writer))) {
            assertLocation();
            signal?.throwIfAborted();
            return;
          }
          await delay(25, undefined, { signal });
        }
      });
      tail = publish.catch(() => {});
      return publish;
    },
  };
}

export function sessionPathsOverlap(left: string, right: string) {
  const a = path.resolve(left).normalize("NFC").toLowerCase();
  const b = path.resolve(right).normalize("NFC").toLowerCase();
  return (
    a === b ||
    a.startsWith(b.endsWith(path.sep) ? b : b + path.sep) ||
    b.startsWith(a.endsWith(path.sep) ? a : a + path.sep)
  );
}

async function readPresence(paths: RuntimePaths, purpose: "observe" | "write") {
  const records = (await fs.readdir(paths.directory)).filter((name) => name.startsWith("presence-"));
  if (records.some((name) => !recordName.test(name))) throw invalid();
  let live = 0;
  let otherProcess = false;
  const files = new Set<string>();
  const pending = new Set<string>();
  for (const name of records) {
    const file = path.join(paths.directory, name);
    const value = await readPrivateRecord(file, "Pi session presence").catch((cause: unknown) => {
      throw new Error(invalid().message, { cause });
    });
    if (value === undefined) continue;
    if (
      !owner(value, paths.root) ||
      name !== `presence-${value.id}.json` ||
      !Array.isArray(value.files) ||
      value.files.length > 2 ||
      !value.files.every(validPath) ||
      (value.pending !== undefined && !validPath(value.pending))
    )
      throw invalid();
    const exited = await processExited(value).catch((error: unknown) => {
      if (purpose === "observe" && error instanceof UnverifiedProcessError) return false;
      throw error;
    });
    if (exited) {
      await fs.rm(file, { force: true });
      continue;
    }
    if (++live > 1024) throw invalid();
    if (value.pid !== process.pid) otherProcess = true;
    for (const target of value.files) files.add(target);
    if (value.pending !== undefined) pending.add(value.pending);
  }
  return { files: [...files], pending: [...pending], otherProcess };
}

export function sessionPresenceReader(root: string) {
  let tail: Promise<unknown> = Promise.resolve();
  const initialize = async () => {
    const paths = await runtimePaths(root);
    if (paths.root !== root) throw invalid();
    const assertLocation = directoryGuard(paths);
    const owner = await newOwner(paths);
    assertLocation();
    return { paths, assertLocation, owner };
  };
  let location: ReturnType<typeof initialize> | undefined;
  const locate = () => (location ??= initialize());
  async function hasOtherProcess() {
    const { paths, assertLocation } = await locate();
    assertLocation();
    const { otherProcess } = await readPresence(paths, "write");
    assertLocation();
    return otherProcess;
  }
  return {
    hasOtherProcess,
    async requireExclusiveWriter() {
      assertNoPeer(await hasOtherProcess());
    },
    async files() {
      const { paths, assertLocation } = await locate();
      assertLocation();
      const { files } = await readPresence(paths, "observe");
      assertLocation();
      return files;
    },
    protect<T>(targets: readonly string[], action: () => Promise<T>, validate: () => void): Promise<T> {
      const protectedWrite = tail.then(async () => {
        const { paths, assertLocation, owner } = await locate();
        assertLocation();
        const previous = await readMarker(paths);
        if (previous && !(await processExited(previous))) throw invalid();
        const identity = { ...owner, id: randomUUID() };
        const file = path.join(paths.directory, markerName);
        assertLocation();
        validate();
        await publishPrivateRecord(paths, file, identity);
        return withCleanup(
          async () => {
            assertLocation();
            const { files, pending, otherProcess } = await readPresence(paths, "write");
            assertNoPeer(otherProcess);
            if (
              targets.some(
                (target) =>
                  files.some((file) => sessionPathsOverlap(target, file)) ||
                  pending.some((dir) => sessionPathsOverlap(target, dir)),
              )
            )
              throw new Error(
                "A live Pi session or session transition protects this path. Wait or reload the other Pi before retrying.",
              );
            assertLocation();
            validate();
            return action();
          },
          async () => {
            assertLocation();
            if ((await readMarker(paths))?.id !== identity.id) throw invalid();
            assertLocation();
            await fs.rm(file);
          },
        );
      });
      tail = protectedWrite.catch(() => {});
      return protectedWrite;
    },
  };
}
