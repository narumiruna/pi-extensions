import fs from "node:fs/promises";
import type { CommandOptions } from "../commands/command-types.js";
import { type EngineContext, engineHost } from "../host.js";
import { syncSessionsSelected } from "../policy/directory.js";
import { mergeJournalPath } from "../recovery/merge-journal.js";
import { requireNoPendingPublication } from "../recovery/publication-recovery.js";
import { loadConfigForCheck, syncCheckConfigFingerprint } from "../settings/config.js";
import { effectiveSessionRoot } from "../snapshot/session-paths.js";
import { pendingTransactionEntries } from "../snapshot/snapshot-transaction-directory.js";
import { captureStartupReviewLock, withLock } from "../state/lock.js";
import { readStateForConfig, syncStateFingerprint } from "../state/sync-state-store.js";
import { captureMutationOwner } from "./mutation-owner.js";

const MANUAL_BUDGET_MS = 120_000;

async function reviewState(ctx: EngineContext, setup: string | undefined, signal: AbortSignal) {
  const config = await loadConfigForCheck(setup, signal);
  if ((await pendingTransactionEntries()).length)
    throw new Error("Interrupted local transfer. Review recovery before continuing.");
  await requireNoPendingPublication(config);
  const journal = await fs.lstat(mergeJournalPath(config), { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  const sessions = config.scope === "agent-directory" || syncSessionsSelected(config);
  if (sessions && ctx.currentSessionFiles) {
    const current = await ctx.currentSessionFiles();
    if (JSON.stringify([...current].sort()) !== JSON.stringify([...(ctx.protectedSessionFiles ?? [])].sort()))
      throw new Error("Live session protection changed during review; reopen the review.");
  }
  return JSON.stringify([
    syncCheckConfigFingerprint(config),
    syncStateFingerprint(await readStateForConfig(config)),
    journal && `${journal.dev}:${journal.ino}:${journal.ctimeNs}:${journal.size}`,
    sessions && (await effectiveSessionRoot(ctx, config, signal)),
  ]);
}

export async function withManualTransferLock<T>(
  ctx: EngineContext,
  command: string,
  options: CommandOptions,
  run: (signal: AbortSignal) => Promise<T>,
  beforeWrite?: (signal: AbortSignal) => Promise<boolean>,
) {
  const deadline = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal;
  const validate = captureMutationOwner(ctx, signal);
  let remaining = MANUAL_BUDGET_MS;
  let started = performance.now();
  const expire = () => {
    const message = "Pi Sync timed out. Waiting for safe cleanup; check recovery before retrying.";
    if (signal.aborted) return;
    deadline.abort(new DOMException(message, "TimeoutError"));
    engineHost().notify(ctx, message, "warning");
  };
  let timer = setTimeout(expire, remaining).unref();
  async function confirm<R>(ask: () => Promise<R>) {
    clearTimeout(timer);
    remaining -= performance.now() - started;
    if (remaining <= 0) expire();
    signal.throwIfAborted();
    try {
      return await ask();
    } finally {
      started = performance.now();
      timer = setTimeout(expire, remaining).unref();
    }
  }
  try {
    if (beforeWrite && !(await beforeWrite(signal))) return "cancelled" as const;
    validate();
    return await withLock(command, () => run(signal), {
      review: async (ask, unlocked) => {
        const before = await reviewState(ctx, options.setup, signal);
        validate();
        const answer = await unlocked(() => confirm(ask));
        if (!answer) return answer;
        validate();
        engineHost().validateWrite?.();
        const owns = captureStartupReviewLock();
        if (!owns?.()) throw new Error("Pi Sync lost its operation lock.");
        if (before !== (await reviewState(ctx, options.setup, signal)))
          throw new Error("Sync settings, baseline or recovery evidence changed during review; start a fresh review.");
        validate();
        if (!owns()) throw new Error("Pi Sync lost its operation lock.");
        return answer;
      },
    });
  } finally {
    clearTimeout(timer);
  }
}
