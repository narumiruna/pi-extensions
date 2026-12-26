import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { requestAccount } from "./account-request.js";
import { isRecord, isWithin } from "./attachment-utils.js";
import { isAccountBinding } from "./broker-credentials.js";
import type { ChildAccount } from "./types.js";

const failure =
  "Subagent account binding could not be verified. Check the installed Pi Accounts version and selection.";

function companion(pi: ExtensionAPI, ctx: ExtensionContext, attachments: readonly string[]): string {
  const commands = pi.getCommands().filter((c) => c.source === "extension" && c.name === "accounts");
  if (commands.length !== 1) throw new Error(failure);
  const info = commands[0]?.sourceInfo;
  if (!info || !isAbsolute(info.path)) throw new Error(failure);
  const index = realpathSync(info.path);
  const directory = dirname(index);
  const root = dirname(directory);
  if (basename(index) !== "index.ts" || !["src", "dist"].includes(basename(directory))) throw new Error(failure);
  if (
    index !== join(realpathSync(dirname(dirname(info.path))), basename(dirname(info.path)), "index.ts") ||
    (info.baseDir && realpathSync(info.baseDir) !== root) ||
    !["temporary", "project", "user"].includes(info.scope)
  )
    throw new Error(failure);
  if (
    !ctx.isProjectTrusted() &&
    (info.scope === "project" || isWithin(resolve(ctx.cwd), info.path) || isWithin(realpathSync(ctx.cwd), index))
  ) {
    throw new Error(failure);
  }
  const manifest = join(root, "package.json");
  const entry = join(directory, "child-auth.ts");
  if (
    realpathSync(manifest) !== manifest ||
    realpathSync(entry) !== entry ||
    !statSync(entry).isFile() ||
    JSON.parse(readFileSync(manifest, "utf8")).name !== "@narumitw/pi-accounts" ||
    attachments.some((file) => isWithin(root, file))
  )
    throw new Error(failure);
  return entry;
}

export interface AccountAdmission {
  account?: ChildAccount;
  refresh?: () => Promise<boolean>;
  assertCurrent(): void;
}

export async function resolveAccountAdmission(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  provider: string,
  attachments: readonly string[],
  signal: AbortSignal,
): Promise<AccountAdmission | undefined> {
  const timeout = new AbortController();
  const deadline = AbortSignal.any([signal, timeout.signal]);
  const timer = setTimeout(() => timeout.abort(), 30_000);
  timer.unref();
  try {
    const session = ctx.sessionManager;
    const sessionId = session.getSessionId();
    const response = await requestAccount(pi, "accounts:child-binding:v1", {
      session,
      sessionId,
      provider,
      signal: deadline,
    });
    if (!response && !pi.getCommands?.().some((c) => c.source === "extension" && c.name === "accounts")) return;
    const result = response?.reply;
    if (!isRecord(result) || deadline.aborted) throw new Error(failure);
    if (result.status === "unmanaged") return;
    const current = result.current;
    if (typeof current !== "function") throw new Error(failure);
    const assertCurrent = () => {
      try {
        if (
          !deadline.aborted &&
          ctx.sessionManager === session &&
          session.getSessionId() === sessionId &&
          current() === true
        )
          return;
      } catch {}
      throw new Error(failure);
    };
    if (result.status === "builtin") return { assertCurrent };
    const refresh = result.refresh;
    if (result.status !== "bound" || !isAccountBinding(result.binding) || typeof refresh !== "function")
      throw new Error(failure);
    const entry = companion(pi, ctx, attachments);
    const binding = Object.freeze({ ...result.binding });
    return { account: { entry, binding }, refresh: async () => (await refresh()) === true, assertCurrent };
  } catch {
    timeout.abort();
    throw new Error(failure);
  } finally {
    clearTimeout(timer);
  }
}
