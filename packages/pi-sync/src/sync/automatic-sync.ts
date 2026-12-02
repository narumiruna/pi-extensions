import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { setSyncSetupCompletions } from "../commands/command.js";
import { engineContext } from "../runtime/local-host.js";
import { configFromSettings, loadConfigForCheck } from "../settings/config.js";
import { isMissingConfigError } from "../settings/config-errors.js";
import { readLocalConfigObject } from "../settings/settings-store.js";
import { stateDirectoryMigrationNotice } from "../state/state-directory.js";
import { configureSyncStatus } from "../ui/sync-status.js";
import { LOCAL_RECOVERED_NOTICE, recoverLocalTransactions } from "./local-recovery.js";
import { createStartupTimings, type StartupTimingPublisher } from "./startup-timings.js";
import { syncSessionsSelected } from "./sync-policy.js";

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

export async function autoPushSessions(ctx: ExtensionContext, signal: AbortSignal) {
  if (!ctx.hasUI || (ctx.mode !== "tui" && ctx.mode !== "rpc")) return;
  signal.throwIfAborted();
  const config = await loadConfigForCheck(undefined, signal).catch((error: unknown) => {
    if (!isMissingConfigError(error)) throw error;
  });
  signal.throwIfAborted();
  if (!config?.automatic || !syncSessionsSelected(config)) return;
  const { shutdownPush } = await import("./sync-operations.js");
  signal.throwIfAborted();
  await shutdownPush(ctx, {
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
