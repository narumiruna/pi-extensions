import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CommandOptions } from "../commands/command-types.js";
import { type EngineContext, engineHost } from "../engine/host.js";
import { captureMutationOwner } from "../engine/sync/mutation-owner.js";
import { engineContext } from "../runtime/local-host.js";
import { loadConfigForCheck, syncCheckConfigFingerprint } from "../settings/config.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { snapshotOptionsForContext } from "../snapshot/session-paths.js";
import { withLock } from "../state/lock.js";
import { withStateDirectoryAccess } from "../state/state-directory.js";
import { startupTransferEnabled } from "./agent-policy.js";
import {
  assertLocalRecoveryCleared,
  LOCAL_RECOVERED_NOTICE,
  reconcileInterruptedTransfer,
  recoverLocalTransactions,
} from "./local-recovery.js";

const engine = () => import("../engine/sync/sync-operations.js");
type Operations = Awaited<ReturnType<typeof engine>>;
type Transfer = "pull" | "push" | "sync" | "rollback" | "shutdown";

export async function withTransfer<T>(
  ctx: ExtensionContext,
  kind: Transfer,
  options: CommandOptions,
  run: (owned: EngineContext, options: CommandOptions, operations: Operations) => Promise<T>,
): Promise<T | "cancelled" | "applied"> {
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  const owned = await engineContext(ctx, options.reload);
  const validate = captureMutationOwner(owned, signal);
  const writable = () => {
    validate();
    engineHost().validateWrite?.();
  };
  return withStateDirectoryAccess(async () => {
    writable();
    if (await recoverLocalTransactions(owned, signal)) {
      if (!signal.aborted) ctx.ui.notify(LOCAL_RECOVERED_NOTICE, "warning");
      return "cancelled";
    }
    const locked = async () => {
      writable();
      await assertLocalRecoveryCleared();
      const operations = await engine();
      writable();
      const onCommit = () => {
        writable();
        options.onCommit?.();
      };
      const input = { ...options, signal, onCommit };
      if (kind === "pull" && !options.force && options.directionalAction?.intent !== "review-force") {
        const result = await reconcileInterruptedTransfer(owned, input, operations.syncBoth);
        if (result === "applied" || result === "cancelled") return result;
      }
      return run(owned, input, operations);
    };
    return kind === "shutdown" ? locked() : withLock(kind, locked);
  });
}

export const push = (ctx: ExtensionContext, options: CommandOptions) =>
  withTransfer(ctx, "push", options, (owned, input, operations) => operations.push(owned, input));

export const pull = (ctx: ExtensionContext, options: CommandOptions) =>
  withTransfer(ctx, "pull", options, (owned, input, operations) => operations.pull(owned, input));

export async function syncBoth(ctx: ExtensionContext, options: CommandOptions) {
  return withTransfer(ctx, "sync", options, async (owned, input, operations) => {
    if (!options.auto) return operations.syncBoth(owned, input);
    const validate = (config?: AnySyncConfig) => {
      input.signal?.throwIfAborted();
      engineHost().validateWrite?.();
      if (
        !ctx.isIdle() ||
        (config &&
          (!startupTransferEnabled(config) || syncCheckConfigFingerprint(config) !== options.automaticFingerprint))
      )
        throw new Error("Startup transfer is no longer authorized or idle.");
    };
    const config = await loadConfigForCheck(undefined, input.signal);
    validate(config);
    const { inspectSync } = await import("../engine/sync/sync-inspection.js");
    validate();
    const inspection = await inspectSync(config, snapshotOptionsForContext(owned, config), input.signal);
    validate(await loadConfigForCheck(undefined, input.signal));
    if (inspection.firstSync || !inspection.head || inspection.selectionState?.kind !== "same")
      throw new Error(
        "Startup transfer requires a fresh initialized baseline and matching selection; use reviewed sync.",
      );
    return operations.syncBoth(owned, { ...input, yes: true, silent: true, reload: false, background: { validate } });
  });
}

export async function rollback(ctx: ExtensionContext, options: CommandOptions) {
  await withTransfer(ctx, "rollback", options, (owned, input, operations) => operations.rollback(owned, input));
}

export async function shutdownPush(ctx: ExtensionContext, options: CommandOptions) {
  await withTransfer(ctx, "shutdown", options, async (owned, input, operations) => {
    const { pushSessionsOnShutdown } = await import("../engine/sync/session-push.js");
    input.signal?.throwIfAborted();
    await pushSessionsOnShutdown(owned, input, { operations: async () => operations });
  });
}

export async function diff(ctx: ExtensionContext, options: CommandOptions) {
  if (ctx.mode !== "tui" || !ctx.hasUI) {
    const operations = await engine();
    options.signal?.throwIfAborted();
    await withStateDirectoryAccess(() => operations.diff(ctx, options));
    return;
  }
  const [{ openDiffReview }, { showSyncDiffReview }] = await Promise.all([
    import("./local-diff-review.js"),
    import("../ui/diff-review.js"),
  ]);
  options.signal?.throwIfAborted();
  return showSyncDiffReview(
    ctx,
    (signal) => openDiffReview(ctx, options.setup, options.diffReviewFingerprint, signal, options.signal),
    options.signal,
  );
}

export async function history(ctx: ExtensionContext, options: CommandOptions) {
  const [operations, owned] = await Promise.all([engine(), engineContext(ctx, options.reload)]);
  const validate = captureMutationOwner(owned, options.signal);
  validate();
  const beforeWrite = async () => {
    validate();
    engineHost().validateWrite?.();
    const signal = options.signal ?? new AbortController().signal;
    if (!(await recoverLocalTransactions(owned, signal))) return true;
    validate();
    ctx.ui.notify(LOCAL_RECOVERED_NOTICE, "warning");
    return false;
  };
  await withStateDirectoryAccess(() =>
    operations.history(
      owned,
      {
        ...options,
        onCommit: () => {
          engineHost().validateWrite?.();
          options.onCommit?.();
        },
      },
      undefined,
      validate,
      beforeWrite,
    ),
  );
}
