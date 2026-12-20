import childProcess, { type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execFile = promisify(childProcess.execFile);
const FORCE_KILL_DELAY_MS = 250;

export async function editInExternalEditor(
  content: string,
  command: string | undefined,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const [editor, ...args] = editorCommand(command);
  const directory = await fs.mkdtemp(resolve(tmpdir(), "pi-editor-"));
  let edited: string;
  try {
    const file = join(directory, "prompt.md");
    await fs.writeFile(file, content, { flag: "wx", mode: 0o600, signal });
    await runEditorProcess(editor, [...args, file], signal);
    edited = await readDraft(file, signal);
  } finally {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
  }
  signal.throwIfAborted();
  return edited === content ? content : edited.replace(/^\uFEFF/u, "").replace(/\n$/u, "");
}

function editorCommand(command: string | undefined): string[] {
  const input =
    (typeof command === "string" && command.trim()) ||
    process.env.VISUAL?.trim() ||
    process.env.EDITOR?.trim() ||
    (process.platform === "win32" ? "notepad" : "nano");

  const args: string[] = [];
  let token: string | undefined;
  let quote: string | undefined;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (!quote && /\s/u.test(char)) {
      if (token !== undefined) args.push(token);
      token = undefined;
      continue;
    }
    token ??= "";
    const next = input[i + 1];
    if (char === quote) quote = undefined;
    else if (!quote && (char === '"' || char === "'")) quote = char;
    else if (char === "\\" && quote !== "'" && (next === '"' || (!quote && /['\s]/u.test(next)))) {
      token += next;
      i++;
    } else token += char;
  }
  if (token !== undefined) args.push(token);
  if (quote || !args[0]) throw new Error("Invalid external editor command");
  return args;
}

async function runEditorProcess(editor: string, args: string[], signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const child = childProcess.spawn(editor, args, { shell: false, stdio: "inherit" });
  const exit = Promise.withResolvers<number | null>();
  child.once("close", exit.resolve);
  child.on("error", (error) => {
    if (!signal.aborted) exit.reject(error);
  });

  let cleanup: Promise<void> | undefined;
  function abort() {
    cleanup = stopEditor(child, exit.promise).finally(() => exit.resolve(null));
  }
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    const code = await exit.promise;
    signal.throwIfAborted();
    if (code !== 0) throw new Error("External editor failed");
  } finally {
    signal.removeEventListener("abort", abort);
    await cleanup;
  }
}

async function stopEditor(child: ChildProcess, closed: Promise<number | null>) {
  const pid = child.pid;
  const systemRoot = process.env.SystemRoot;
  if (pid && process.platform === "win32" && systemRoot && isAbsolute(systemRoot)) {
    try {
      await execFile(join(systemRoot, "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 1000,
      });
    } catch {}
  }
  const descendants = new Map<number, string>();
  if (process.platform !== "win32" && pid) await refreshDescendants(child, descendants);
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    for (const id of descendants.keys()) {
      try {
        process.kill(id, signal);
      } catch {}
    }
    try {
      child.kill(signal);
    } catch {}
    const end = performance.now() + FORCE_KILL_DELAY_MS;
    while (descendants.size && performance.now() < end) {
      await delay(15);
      await refreshDescendants(child, descendants);
    }
    if (!descendants.size) {
      const remaining = Math.max(1, end - performance.now());
      if (await Promise.race([closed.then(() => true), delay(remaining, false, { ref: false })])) return;
    }
  }
  child.unref();
}

async function refreshDescendants(child: ChildProcess, tracked: Map<number, string>) {
  const pid = child.pid;
  if (!pid) return;
  let output: string;
  try {
    const result = await execFile("ps", ["-A", "-o", "pid=,ppid=,stat=,lstart="], {
      env: { PATH: "/bin:/usr/bin", LC_ALL: "C" },
      timeout: FORCE_KILL_DELAY_MS,
      maxBuffer: 8 * 1024 * 1024,
    });
    output = result.stdout;
  } catch {
    return;
  }
  const starts = new Map<number, string>();
  const children = new Map<number, number[]>();
  for (const row of output.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/u.exec(row);
    if (!match || match[3].startsWith("Z")) continue;
    const id = Number(match[1]);
    if (id <= 1 || id === process.pid) continue;
    const parent = Number(match[2]);
    starts.set(id, match[4]);
    const siblings = children.get(parent) ?? [];
    siblings.push(id);
    children.set(parent, siblings);
  }
  for (const [id, start] of tracked) if (starts.get(id) !== start) tracked.delete(id);
  const roots = [...tracked.keys()];
  if (child.exitCode === null && child.signalCode === null) roots.push(pid);
  for (const root of roots) {
    for (const id of children.get(root) ?? []) {
      const start = starts.get(id);
      if (!start || tracked.has(id)) continue;
      tracked.set(id, start);
      roots.push(id);
    }
  }
}

async function readDraft(file: string, signal: AbortSignal): Promise<string> {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  if (!O_NOFOLLOW && !(await fs.lstat(file)).isFile()) throw new Error("Invalid external editor file");
  const handle = await fs.open(file, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Invalid external editor file");
    return await handle.readFile({ encoding: "utf8", signal });
  } finally {
    await handle.close();
  }
}
