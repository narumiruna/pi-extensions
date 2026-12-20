import childProcess from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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

  let timer: NodeJS.Timeout | undefined;
  function kill(name: NodeJS.Signals) {
    try {
      child.kill(name);
    } catch {}
  }
  function abort() {
    timer = setTimeout(() => {
      kill("SIGKILL");
      child.unref();
      exit.reject(signal.reason);
    }, FORCE_KILL_DELAY_MS);
    kill("SIGTERM");
  }
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    const code = await exit.promise;
    signal.throwIfAborted();
    if (code !== 0) throw new Error("External editor failed");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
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
