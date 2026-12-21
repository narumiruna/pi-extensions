import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { setSyncSetupCompletions } from "../commands/command.js";
import { configFromSettings, loadConfigForCheck, syncCheckConfigFingerprint } from "../engine/settings/config.js";
import { isMissingConfigError } from "../engine/settings/config-errors.js";
import { lifecycleActions } from "../engine/settings/lifecycle.js";
import { readLocalConfigObject } from "../engine/settings/settings-store.js";
import { stateDirectoryMigrationNotice } from "../engine/state/state-directory.js";
import { createStartupTimings, type StartupTimingPublisher } from "../engine/sync/startup-timings.js";
import { engineContext } from "../runtime/local-host.js";
import { configureSyncStatus } from "../ui/sync-status.js";
import { LOCAL_RECOVERED_NOTICE, recoverLocalTransactions } from "./local-recovery.js";

export async function startSession(ctx: ExtensionContext, signal: AbortSignal, publish?: StartupTimingPublisher) {
  signal.throwIfAborted();
  if (!ctx.hasUI || (ctx.mode !== "tui" && ctx.mode !== "rpc")) return { debug: false };
  const timings = createStartupTimings(publish);
  const owned = await engineContext(ctx);
  const recovered = await timings.measure("transaction recovery", () => recoverLocalTransactions(owned, signal));
  signal.throwIfAborted();
  if (recovered) ctx.ui.notify(LOCAL_RECOVERED_NOTICE, "warning");
  const notice = stateDirectoryMigrationNotice();
  if (notice) ctx.ui.notify(notice, "warning");
  const settings = await timings.measure("settings read", readLocalConfigObject);
  signal.throwIfAborted();
  const debug = settings?.debug ?? false;
  configureSyncStatus(ctx, settings?.showStatus ?? true);
  setSyncSetupCompletions(Object.keys(settings?.syncSetups ?? {}));
  let report: string | undefined;
  timings.publish(
    ctx,
    debug,
    signal,
    "local initialization",
    "completed",
    debug
      ? (value) => {
          report = value;
        }
      : undefined,
  );
  return {
    debug,
    report,
    recovered,
    config: !recovered && settings?.activeSyncSetup ? configFromSettings(settings) : undefined,
  };
}

export async function runShutdownAction(ctx: ExtensionContext, reason: string | undefined, signal: AbortSignal) {
  if (!ctx.hasUI || (ctx.mode !== "tui" && ctx.mode !== "rpc")) return;
  signal.throwIfAborted();
  const config = await loadConfigForCheck(undefined, signal).catch((error: unknown) => {
    if (!isMissingConfigError(error)) throw error;
  });
  signal.throwIfAborted();
  if (!config) return;
  const { onShutdown, legacy } = lifecycleActions(config);
  if (onShutdown === "off" || (legacy ? reason === "reload" : reason !== "quit")) return;
  const { shutdownPush, syncBoth } = await import("./sync-operations.js");
  signal.throwIfAborted();
  const run = onShutdown === "push" ? shutdownPush : syncBoth;
  await run(ctx, {
    automaticAction: onShutdown === "push" ? "shutdown-push" : "shutdown-sync",
    automaticFingerprint: syncCheckConfigFingerprint(config),
    args: [],
    yes: true,
    auto: true,
    silent: true,
    force: false,
    stale: false,
    reload: false,
    signal,
  });
}
