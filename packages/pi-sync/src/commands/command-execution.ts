import type { ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { engineHost } from "../engine/host.js";
import { loadConfigForCheck, syncCheckConfigFingerprint } from "../engine/settings/config.js";
import { activeLocalConfigPath, createLocalConfigDocument, localConfigPath } from "../engine/settings/config-file.js";
import { localConfigTemplate, readLocalConfigObject } from "../engine/settings/settings-store.js";
import type { AnySyncConfig } from "../engine/settings/settings-types.js";
import { unlock } from "../engine/state/lock.js";
import {
  migrateLegacyStateDirectory,
  stateDirectoryMigrationNotice,
  withStateDirectoryAccess,
} from "../engine/state/state-directory.js";
import { DirectionalDestinationConflict, DirectionalReviewChangedError } from "../engine/sync/directional-conflict.js";
import { RemoteSelectionMismatchError } from "../engine/sync/remote-selection-mismatch.js";
import { throwIfAborted } from "../engine/sync/signals.js";
import { syncErrorGuidance } from "../engine/sync/sync-error-guidance.js";
import {
  errorMessage,
  isSyncDecisionRequiredError,
  SetupPullRequiresUiError,
  SyncPeerError,
} from "../engine/sync/sync-errors.js";
import { safeTerminalText } from "../engine/text.js";
import { engineContext } from "../runtime/local-host.js";
import type { SyncLoaders } from "../sync/sync-loaders.js";
import type { DirectionalIntent, RunRouteIntent, RunRouteResult } from "../ui/cancellable-operation.js";
import { trackOperationDialogs } from "../ui/operation-dialogs.js";
import { setSyncStatus } from "../ui/sync-status.js";
import {
  parseOptions,
  resolveSyncCommand,
  retiredSyncCommandGuidance,
  splitArgs,
  usage,
  validateCommandOptions,
} from "./command.js";
import type { CommandOptions } from "./command-types.js";

export async function executeRecoveryCommand(
  rawArgs: string,
  ctx: ExtensionContext,
  signal: AbortSignal | undefined,
  loaders: SyncLoaders,
  onCommit?: () => void,
  setup?: string,
): Promise<RunRouteResult> {
  try {
    const [subcommand, ...rest] = splitArgs(rawArgs);
    if (subcommand !== "sync" && subcommand !== "pull" && subcommand !== "push") {
      throw new Error(`Unsupported sync recovery route: ${subcommand ?? "missing"}`);
    }
    const options: CommandOptions = { ...parseOptions(rest), reload: false };
    if (setup !== undefined) options.setup = setup;
    if (signal) options.signal = signal;
    if (onCommit) options.onCommit = onCommit;
    validateCommandOptions(subcommand, options);
    const operations = await loaders.operations();
    throwIfAborted(options.signal);
    if (subcommand === "push") {
      const outcome = await operations.push(ctx, options);
      return { kind: "completed", ...(outcome ? { outcome } : {}) };
    }
    if (subcommand === "pull") {
      const outcome = await operations.pull(ctx, options);
      return { kind: "completed", ...(outcome ? { outcome } : {}) };
    }
    await operations.syncBoth(ctx, options);
    return { kind: "completed" };
  } catch (error) {
    if (signal?.aborted) return { kind: "failed" };
    setSyncStatus(ctx, undefined);
    if (error instanceof RemoteSelectionMismatchError) {
      return { kind: "remote-selection-required", decision: error.decision };
    }
    if (isSyncDecisionRequiredError(error)) {
      return { kind: "decision-required", decision: error.decision };
    }
    return reportFailure(ctx, error);
  }
}

export async function executeCommand(
  rawArgs: string,
  ctx: ExtensionCommandContext,
  signal: AbortSignal | undefined,
  loaders: SyncLoaders,
  onCommit?: () => void,
  setup?: string,
  onDialog?: (active: boolean) => void,
  retryRefusal = false,
  intent?: RunRouteIntent,
): Promise<RunRouteResult> {
  ctx = trackOperationDialogs(ctx, onDialog);
  const directional = intent?.intent === "read-diff" || intent?.intent === "verify-publication" ? undefined : intent;
  try {
    const command = await resolveSyncCommand(rawArgs, ctx);
    if (signal?.aborted || !command) return { kind: "completed" };
    const { subcommand, rest } = command;
    const retired = retiredSyncCommandGuidance(subcommand);
    if (retired) {
      ctx.ui.notify(retired, "warning");
      return { kind: "failed" };
    }
    if (directional) {
      if ((subcommand !== "push" && subcommand !== "pull") || rest.length || !setup || retryRefusal)
        throw new Error("Invalid directional action.");
      return await runDirectionalAction(loaders, ctx, subcommand, setup, directional, signal, onCommit);
    }
    const options: CommandOptions = parseOptions(rest);
    if (setup !== undefined) options.setup = setup;
    if (signal) options.signal = signal;
    if (onCommit) options.onCommit = onCommit;
    validateCommandOptions(subcommand, options);
    if (intent?.intent === "read-diff") {
      if (subcommand !== "diff" || !setup || rest.length) throw new Error("Invalid diff review action.");
      options.diffReviewFingerprint = intent.fingerprint;
    } else if (intent?.intent === "verify-publication") {
      if (subcommand !== "sync" || !setup || rest.length) throw new Error("Invalid publication recovery action.");
      options.publicationReviewFingerprint = intent.fingerprint;
    }
    if (retryRefusal) throw new Error("Model retries are no longer supported. Use reviewed manual sync.");

    switch (subcommand) {
      case "help":
        ctx.ui.notify(usage(), "info");
        return { kind: "completed" };
      case "use": {
        const { useSyncSetup } = await loaders.setupSwitch();
        throwIfAborted(options.signal);
        await useSyncSetup(
          ctx,
          options.args[0] ?? "",
          async (selectedSetup) => {
            const operations = await loaders.operations();
            throwIfAborted(options.signal);
            return operations.pull(ctx, { ...options, setup: selectedSetup });
          },
          undefined,
          options.signal,
        );
        return { kind: "completed" };
      }
      case "init":
        await initConfig(ctx, signal);
        return { kind: "completed" };
      case "files": {
        const { showFileSelection } = await import("../ui/file-selection.js");
        throwIfAborted(options.signal);
        await showFileSelection(ctx, options.setup, options.signal);
        return { kind: "completed" };
      }
      case "diff": {
        const operations = await loaders.operations();
        throwIfAborted(options.signal);
        const result = await operations.diff(ctx, options);
        return { kind: result === "close" ? "closed" : "completed" };
      }
      case "conflicts": {
        const { showConflicts } = await import("../sync/conflict-review.js");
        throwIfAborted(options.signal);
        await showConflicts(ctx, options);
        return { kind: "completed" };
      }
      case "push": {
        const operations = await loaders.operations();
        throwIfAborted(options.signal);
        const outcome = await operations.push(ctx, options);
        return { kind: "completed", ...(outcome ? { outcome } : {}) };
      }
      case "pull": {
        const operations = await loaders.operations();
        throwIfAborted(options.signal);
        const outcome = await operations.pull(ctx, options);
        return { kind: "completed", ...(outcome ? { outcome } : {}) };
      }
      case "sync": {
        const operations = await loaders.operations();
        throwIfAborted(options.signal);
        await operations.syncBoth(ctx, options);
        return { kind: "completed" };
      }
      case "history": {
        const operations = await loaders.operations();
        throwIfAborted(options.signal);
        await operations.history(ctx, options);
        return { kind: "completed" };
      }
      case "rollback": {
        const operations = await loaders.operations();
        throwIfAborted(options.signal);
        await operations.rollback(ctx, options);
        return { kind: "completed" };
      }
      case "migrate-state":
        await migrateStateDirectory(ctx, options);
        return { kind: "completed" };
      case "unlock":
        stateDirectoryMigrationNotice();
        engineHost().validateWrite?.();
        await withStateDirectoryAccess(async () => unlock(await engineContext(ctx), options));
        return { kind: "completed" };
      default:
        ctx.ui.notify(`Unknown /sync command: ${subcommand}\n\n${usage()}`, "warning");
        return { kind: "failed" };
    }
  } catch (error) {
    if (signal?.aborted) return { kind: "failed" };
    setSyncStatus(ctx, undefined);
    if (directional) return reportFailure(ctx, error, true);
    if (error instanceof SetupPullRequiresUiError) throw error;
    if (error instanceof RemoteSelectionMismatchError) {
      return { kind: "remote-selection-required", decision: error.decision };
    }
    if (isSyncDecisionRequiredError(error)) {
      return { kind: "decision-required", decision: error.decision };
    }
    return reportFailure(ctx, error);
  }
}

function reportFailure(ctx: ExtensionContext, error: unknown, directional = false): RunRouteResult {
  const message = directional ? safeTerminalText(errorMessage(error)).slice(0, 1200) : syncErrorGuidance(error);
  const blocked = error instanceof SyncPeerError && error.stage === "preflight";
  ctx.ui.notify(message, blocked && ctx.mode === "tui" ? "warning" : "error");
  return { kind: "failed" };
}

async function runDirectionalAction(
  loaders: SyncLoaders,
  ctx: ExtensionCommandContext,
  direction: "push" | "pull",
  setup: string,
  directional: DirectionalIntent,
  signal: AbortSignal | undefined,
  onCommit: (() => void) | undefined,
): Promise<RunRouteResult> {
  const validate = (config: AnySyncConfig) => {
    signal?.throwIfAborted();
    if (config.setupName !== setup || syncCheckConfigFingerprint(config) !== directional.fingerprint)
      throw new Error("The sync setup changed. Reopen the action before transferring.");
  };
  const operations = await loaders.operations();
  validate(await loadConfigForCheck(undefined, signal));
  const run = () =>
    operations[direction](ctx, {
      ...parseOptions([]),
      reload: false,
      setup,
      signal,
      onCommit,
      directionalAction: { intent: directional.intent, validate },
    });
  try {
    let outcome: Awaited<ReturnType<typeof run>>;
    try {
      outcome = await run();
    } catch (error) {
      if (!(error instanceof DirectionalReviewChangedError) || directional.intent !== "review-force") throw error;
      validate(await loadConfigForCheck(undefined, signal));
      outcome = await run();
    }
    return { kind: "completed", ...(outcome ? { outcome } : {}) };
  } catch (error) {
    if (
      error instanceof DirectionalDestinationConflict &&
      directional.intent === "reject-conflicts" &&
      !signal?.aborted
    )
      return { kind: "destination-conflict" };
    throw error;
  }
}

async function migrateStateDirectory(ctx: ExtensionCommandContext, options: CommandOptions) {
  stateDirectoryMigrationNotice();
  if (
    !options.yes &&
    !(await ctx.ui.confirm(
      "Migrate pi-sync state directory",
      "Confirm that every older Pi process is closed. Preserve both roots and pending journals on failure.",
      { signal: options.signal },
    ))
  ) {
    if (!options.signal?.aborted) ctx.ui.notify("Pi Sync state migration cancelled.", "info");
    return;
  }
  throwIfAborted(options.signal);
  engineHost().validateWrite?.();
  const result = await migrateLegacyStateDirectory();
  throwIfAborted(options.signal);
  ctx.ui.notify(
    result.status === "ready" ? "pi-sync already uses the canonical pi-sync/ state directory." : result.message,
    result.status === "deferred" ? "warning" : "info",
  );
}

async function initConfig(ctx: ExtensionCommandContext, signal?: AbortSignal) {
  const configPath = localConfigPath();
  const existing = await readLocalConfigObject();
  throwIfAborted(signal);
  if (existing) {
    const activePath = await activeLocalConfigPath();
    throwIfAborted(signal);
    ctx.ui.notify(`Config already exists: ${activePath}`, "info");
    return;
  }

  if (ctx.mode === "tui") {
    const { showSetupWizard } = await import("../ui/setup/setup-wizard.js");
    throwIfAborted(signal);
    await showSetupWizard(ctx, signal);
    return;
  }
  await createLocalConfigDocument(localConfigTemplate(), signal);
  throwIfAborted(signal);
  ctx.ui.notify(`Created ${configPath}. Add a storage connection and sync setup before syncing.`, "info");
}
