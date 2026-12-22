import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CommandOptions } from "../commands/command-types.js";
import { type EngineContext, engineHost } from "../engine/host.js";
import { loadConfigForCheck } from "../engine/settings/config.js";
import { lifecycleActions } from "../engine/settings/lifecycle.js";
import type { AnySyncConfig } from "../engine/settings/settings-types.js";
import { captureStartupReviewLock, withLock } from "../engine/state/lock.js";
import { withStateDirectoryAccess } from "../engine/state/state-directory.js";
import { authorizeAutomatic, requireSyncWriter } from "../engine/sync/automatic-policy.js";
import { captureMutationOwner } from "../engine/sync/mutation-owner.js";
import { engineContext } from "../runtime/local-host.js";
import {
  assertAutomaticRecoveryCleared,
  assertLocalRecoveryCleared,
  LOCAL_RECOVERED_NOTICE,
  reconcileInterruptedTransfer,
  recoverLocalTransactions,
} from "./local-recovery.js";

const engine = () => import("../engine/sync/sync-operations.js");
type Operations = Awaited<ReturnType<typeof engine>>;
type Transfer = "pull" | "push" | "sync" | "rollback";

export async function withTransfer<T>(
  ctx: ExtensionContext,
  kind: Transfer,
  options: CommandOptions,
  run: (owned: EngineContext, options: CommandOptions, operations: Operations) => Promise<T>,
): Promise<T | "cancelled" | "applied"> {
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  if (!options.auto && options.automaticAction) throw new Error("Automatic actions cannot run as manual transfers.");
  const owned = await engineContext(ctx, options.reload);
  const validate = captureMutationOwner(owned, signal);
  const writable = () => {
    validate();
    engineHost().validateWrite?.();
  };
  return withStateDirectoryAccess(async () => {
    writable();
    const locked = async (signal: AbortSignal) => {
      signal.throwIfAborted();
      writable();
      if (!options.auto) await assertLocalRecoveryCleared();
      const operations = await engine();
      writable();
      const onCommit = () => {
        signal.throwIfAborted();
        writable();
        options.onCommit?.();
      };
      const input: CommandOptions = { ...options, signal, onCommit };
      if (options.auto) {
        if (kind === "rollback") throw new Error("Rollback requires manual review.");
        const ownsLock = captureStartupReviewLock();
        const config = await loadConfigForCheck(undefined, signal);
        const validate = (latest: AnySyncConfig = config) => {
          writable();
          if (!ownsLock?.()) throw new Error("Pi Sync lost its operation lock.");
          authorizeAutomatic(owned, options, latest, kind);
        };
        validate();
        if (options.automaticAction === "startup-sync" && !options.startupRetry && lifecycleActions(config).legacy)
          await assertLocalRecoveryCleared();
        else await assertAutomaticRecoveryCleared(config);
        if (options.automaticAction === "shutdown-sync") await requireSyncWriter("write");
        validate(await loadConfigForCheck(undefined, signal));
        input.background = { validate };
        input.onCommit = () => {
          validate();
          options.onCommit?.();
        };
        try {
          return await run(owned, input, operations);
        } catch (error) {
          if (!signal.aborted) await assertAutomaticRecoveryCleared(config, error);
          throw error;
        }
      }
      if (kind === "pull" && !options.force && options.directionalAction?.intent !== "review-force") {
        const result = await reconcileInterruptedTransfer(owned, input, operations.syncBoth);
        if (result === "applied" || result === "cancelled") return result;
      }
      return run(owned, input, operations);
    };
    if (options.auto) return withLock(kind, () => locked(signal));
    const { withManualTransferLock } = await import("../engine/sync/transfer-lock.js");
    return withManualTransferLock(owned, kind, options, locked, (signal) => prepareTransfer(owned, signal, validate));
  });
}

async function prepareTransfer(owned: EngineContext, signal: AbortSignal, validate: () => void) {
  const recovered = await recoverLocalTransactions(owned, signal);
  validate();
  signal.throwIfAborted();
  if (!recovered) return true;
  engineHost().notify(owned, LOCAL_RECOVERED_NOTICE, "warning");
  return false;
}

export const push = (ctx: ExtensionContext, options: CommandOptions) =>
  withTransfer(ctx, "push", options, (owned, input, operations) => operations.push(owned, input));

export const pull = (ctx: ExtensionContext, options: CommandOptions) =>
  withTransfer(ctx, "pull", options, (owned, input, operations) => operations.pull(owned, input));

export const syncBoth = (ctx: ExtensionContext, options: CommandOptions) =>
  withTransfer(ctx, "sync", options, (owned, input, operations) => operations.syncBoth(owned, input));

export async function rollback(ctx: ExtensionContext, options: CommandOptions) {
  await withTransfer(ctx, "rollback", options, (owned, input, operations) => operations.rollback(owned, input));
}

export async function shutdownPush(ctx: ExtensionContext, options: CommandOptions) {
  await withTransfer(ctx, "push", options, async (owned, input, operations) => {
    const { pushSessionsOnShutdown } = await import("../engine/sync/session-push.js");
    input.signal?.throwIfAborted();
    await pushSessionsOnShutdown(owned, input, { operations: async () => operations });
  });
}

export async function diff(ctx: ExtensionContext, options: CommandOptions) {
  if (ctx.mode !== "tui" || !ctx.hasUI) {
    const queries = await import("../engine/sync/sync-queries.js");
    options.signal?.throwIfAborted();
    await withStateDirectoryAccess(() => queries.diff(ctx, options));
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
  const beforeWrite = async (signal: AbortSignal) => {
    validate();
    engineHost().validateWrite?.();
    return prepareTransfer(owned, signal, validate);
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
