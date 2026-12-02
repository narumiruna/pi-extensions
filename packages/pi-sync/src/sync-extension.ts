import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { completeSyncArguments, retiredSyncCommandGuidance, splitArgs } from "./commands/command.js";
import {
  bindPiDaemonClient,
  installPiDaemonHost,
  PI_SYNC_BINDING_UNAVAILABLE,
  type PiDaemonClient,
  withPiDaemonClient,
} from "./daemon/pi-client.js";
import { sessionPresence } from "./daemon/session-presence.js";
import type { AnySyncConfig } from "./settings/settings-types.js";
import { startupTransferEnabled } from "./sync/agent-policy.js";
import { autoPushSessions, startSession } from "./sync/automatic-sync.js";
import { registerPiSyncDebug } from "./sync/debug-tool.js";
import { combineSignals } from "./sync/signals.js";
import { createStartupCheck } from "./sync/startup-check.js";
import { errorMessage } from "./sync/sync-errors.js";
import { createSyncLoaders, type SyncDependencies } from "./sync/sync-loaders.js";
import { registerStartupTimings } from "./ui/startup-timings-entry.js";
import { createSyncAttentionController } from "./ui/sync-attention.js";
import { createSyncStatusPublisher } from "./ui/sync-status.js";
import { safeTerminalText } from "./ui/terminal-text.js";

type SyncSession = {
  client: PiDaemonClient;
  abort: AbortController;
  check: ReturnType<typeof createStartupCheck>;
  presence?: ReturnType<typeof sessionPresence>;
  releaseStatus: () => void;
  initialization: Promise<AnySyncConfig | false | undefined>;
  shutdown?: { abort?: AbortController; done: Promise<void> };
};

export default function sync(pi: ExtensionAPI, dependencies: Partial<SyncDependencies> = {}) {
  installPiDaemonHost();
  const loaders = createSyncLoaders(dependencies);
  const attention = createSyncAttentionController();
  const status = createSyncStatusPublisher(pi.events);
  const publishTimings = registerStartupTimings(pi);
  const beforeStart = new AbortController();
  let session: SyncSession | undefined;
  const sessionFor = (ctx: ExtensionContext) => (session?.client.isFor(ctx.sessionManager) ? session : undefined);
  const owns = (current: SyncSession) => session === current && current.client.isCurrent();
  const exposeDebugTool = registerPiSyncDebug(pi, (ctx) => {
    const current = sessionFor(ctx);
    if (current?.client.debugEnabled) return { client: current.client, signal: current.client.signal };
  });

  pi.registerCommand("sync", {
    description: "Sync Pi settings through Git, WebDAV, R2, or S3-compatible storage",
    getArgumentCompletions: completeSyncArguments,
    handler: async (args, ctx) => {
      if (!ctx.hasUI || (ctx.mode !== "tui" && ctx.mode !== "rpc"))
        throw new Error("/sync requires TUI or RPC mode so results and safety prompts are observable.");
      const retired = retiredSyncCommandGuidance(splitArgs(args)[0]);
      if (retired) {
        ctx.ui.notify(retired, "warning");
        return;
      }
      const current = sessionFor(ctx);
      if (!current || !owns(current)) {
        if (beforeStart.signal.aborted || splitArgs(args)[0] !== "help") {
          ctx.ui.notify(PI_SYNC_BINDING_UNAVAILABLE, "error");
          return;
        }
        status.bind(ctx);
        const commands = await loaders.commands();
        if (beforeStart.signal.aborted) return;
        ctx.isIdle();
        await commands.handleCommand(args, ctx, beforeStart.signal, loaders, attention);
        return;
      }
      const { client, check, initialization } = current;
      const { signal } = client;
      const reload = new AbortController();
      const commandSignal = combineSignals(signal, reload.signal);
      try {
        await withPiDaemonClient(
          ctx,
          async (ctx) => {
            const [command, action, ...extra] = splitArgs(args);
            const recover = command === "daemon" && action === "recover";
            const ready = recover ? undefined : await initialization;
            if (!owns(current)) {
              if (session === current && !signal.aborted) ctx.ui.notify(PI_SYNC_BINDING_UNAVAILABLE, "error");
              return;
            }
            const needsDaemonRecovery = () => client.ownershipCleanupRequired;
            if (recover || (!command && needsDaemonRecovery())) {
              if (recover && extra.length) {
                ctx.ui.notify("Usage: /sync daemon recover", "error");
                return;
              }
              const commands = await loaders.commands();
              if (!owns(current)) return;
              await commands.handleCommand(
                args,
                ctx,
                commandSignal,
                loaders,
                attention,
                undefined,
                needsDaemonRecovery,
              );
              return;
            }
            const daemonStatus = command === "daemon" && (!action || action === "status");
            const requiresContact = !daemonStatus && !["help", "unlock", "migrate-state"].includes(command ?? "");
            let busyPublished = false;
            try {
              await client.setBusy("command", true, requiresContact);
              busyPublished = requiresContact;
              if (!owns(current)) return;
              if (!daemonStatus) await check.stop();
              if (!owns(current)) return;
              if (
                ready === false &&
                command !== "help" &&
                command !== "unlock" &&
                command !== "migrate-state" &&
                command !== "daemon"
              ) {
                ctx.ui.notify(
                  "pi-sync recovery required. Repair the startup error, then /reload before syncing. Use /sync help for recovery guidance.",
                  "error",
                );
                return;
              }
              if (command === "unlock" || command === "migrate-state") {
                const { stateDirectoryMigrationNotice } = await import("./state/state-directory.js");
                if (!owns(current)) return;
                // Recovery cannot guess an authoritative root when roots coexist or are unsafe.
                stateDirectoryMigrationNotice();
              }
              const commands = await loaders.commands();
              if (!owns(current)) return;
              await commands.handleCommand(
                args,
                ctx,
                commandSignal,
                loaders,
                attention,
                undefined,
                needsDaemonRecovery,
              );
            } catch (error) {
              client.recordOwnershipFailure(error);
              if (!commandSignal.aborted && owns(current)) {
                ctx.ui.notify(`pi-sync command unavailable: ${safeTerminalText(errorMessage(error))}`, "error");
                if (command === "unlock" || command === "migrate-state") throw error;
              }
            } finally {
              if (owns(current)) {
                // Recovery can publish busy facts after bypassing the initial contact check.
                const publish = busyPublished || daemonStatus || command === "unlock" || command === "migrate-state";
                // Release local busy state even if contact failed; do not mask the command result.
                await client.setBusy("command", false, publish && !needsDaemonRecovery()).catch(() => {});
              }
            }
          },
          reload,
          client,
        );
        // Pi reload awaits our shutdown hook. Neither daemon work nor old UI may await reload.
        if (owns(current) && client.canReload(reload)) await ctx.reload();
      } finally {
        client.releaseReload(reload);
        reload.abort();
      }
    },
  });
  pi.on("session_start", async (event, ctx) => {
    const previous = session;
    const replaced = new DOMException("Session replaced", "AbortError");
    beforeStart.abort(replaced);
    previous?.shutdown?.abort?.abort(replaced);
    previous?.abort.abort(replaced);
    const previousCheck = previous?.check.stop();
    const retirePrevious = async (replacementFile?: string) => {
      if (!previous) return;
      const shutdown = previous.shutdown?.done;
      await previous.initialization.catch(() => {});
      await previousCheck;
      try {
        await (shutdown ?? previous.client.disposeForShutdown("resume", replacementFile));
      } catch {
        /* Plain, detached recovery owns uncertain grants; no closed ctx is retained. */
      }
    };
    const abort = new AbortController();
    let client: PiDaemonClient | undefined;
    let releaseStatus: () => void;
    try {
      client = bindPiDaemonClient(ctx, abort.signal, publishTimings);
      releaseStatus = status.start(ctx);
    } catch (error) {
      const retirement = retirePrevious();
      if (previous && !previous.shutdown) previous.shutdown = { done: retirement };
      abort.abort(error);
      if (session === previous) {
        try {
          attention.reset(ctx);
        } catch {}
      }
      await Promise.allSettled([retirement, client?.disposeForShutdown("resume")]);
      previous?.releaseStatus();
      if (session === previous) session = undefined;
      throw error;
    }
    const { signal } = client;
    const check = createStartupCheck(loaders, attention, 30_000, publishTimings);
    const current: SyncSession = {
      client,
      abort,
      check,
      releaseStatus,
      initialization: Promise.resolve(undefined),
    };
    session = current;
    current.initialization = Promise.resolve().then(async () => {
      try {
        let replacementFile: string | undefined;
        try {
          if (previous) await previous.initialization.catch(() => {});
          if (!owns(current)) return false;
          client.validate();
          const manager = ctx.sessionManager;
          replacementFile = manager.getSessionFile?.();
          current.presence = sessionPresence(client.root, manager, event?.previousSessionFile);
          attention.reset(ctx);
          await current.presence.start(signal);
          if (previous) {
            await previousCheck;
            if (!owns(current)) return false;
            // Protect the replacement session before removing old session protection.
            try {
              await client.attachExisting({ allowUpgrade: true });
            } catch {
              /* Initialization below reports an unavailable owner. */
            }
          }
        } finally {
          await retirePrevious(replacementFile);
        }
        if (!owns(current)) return false;
        if (previous) await client.finishReattachment();
        if (!owns(current)) return false;
        return (await withPiDaemonClient(ctx, () => startSession(ctx, signal, publishTimings), undefined, client))
          ?.config;
      } catch (error) {
        if (session === current && !signal.aborted) {
          try {
            ctx.isIdle();
            client.recordOwnershipFailure(error);
            if (ctx.hasUI) {
              const advice = !client.isCurrent()
                ? ` ${PI_SYNC_BINDING_UNAVAILABLE}`
                : client.ownershipCleanupRequired
                  ? " Open /sync to recover the daemon."
                  : "";
              ctx.ui.notify(`pi-sync recovery required: ${safeTerminalText(errorMessage(error))}${advice}`, "error");
            }
          } catch {
            /* SDK context was replaced. */
          }
        }
        return false;
      }
    });
    try {
      const ready = await current.initialization;
      if (session === current && !signal.aborted) exposeDebugTool(client.debugEnabled);
      if (ready === false) {
        client.disableQueueReleaseUI();
        current.releaseStatus();
      }
      if (ready && owns(current) && (ready.automatic || startupTransferEnabled(ready)))
        await withPiDaemonClient(
          ctx,
          async () => {
            check.start(
              ctx,
              signal,
              ready,
              client.debugEnabled ? (report) => client.recordDebug({ event: "startup-timings", report }) : undefined,
            );
          },
          undefined,
          client,
        );
    } catch (error) {
      client.disableQueueReleaseUI();
      current.releaseStatus();
      if (owns(current)) throw error;
    }
  });

  const whileOwned = async (ctx: ExtensionContext, action: (current: SyncSession) => Promise<void>) => {
    const current = sessionFor(ctx);
    if (!current || !owns(current)) return;
    try {
      await action(current);
    } catch (error) {
      if (owns(current)) throw error;
    }
  };
  pi.on("agent_start", (_event, ctx) =>
    whileOwned(ctx, async (current) => {
      const { client, check } = current;
      if (!ctx.hasUI || !["tui", "rpc"].includes(ctx.mode)) {
        await client.attachExisting();
        if (!owns(current)) return;
      }
      await client.setBusy("agent", true);
      if (owns(current)) await check.interrupt(ctx);
    }),
  );
  pi.on("agent_settled", (_event, ctx) =>
    whileOwned(ctx, async (current) => {
      const { client, check } = current;
      await client.setBusy("agent", false);
      if (owns(current))
        await withPiDaemonClient(
          ctx,
          async () => {
            check.settled(ctx);
          },
          undefined,
          client,
        );
    }),
  );
  pi.on("model_select", (_event, ctx) => whileOwned(ctx, ({ client }) => client.update()));

  const pauseForReplacement = async (event: { type: string; targetSessionFile?: string }, ctx: ExtensionContext) => {
    const current = sessionFor(ctx);
    if (!current || current.client.signal.aborted) return;
    const { client, presence, check } = current;
    const { signal } = client;
    if (!owns(current) || !presence) return { cancel: true };
    const results = await Promise.allSettled([client.pauseForSessionChange(), check.stop()]);
    if (!owns(current)) return { cancel: true };
    if (results.some((result) => result.status === "rejected")) {
      ctx.ui.notify(
        "pi-sync could not drain its writer. Repair or stop the existing daemon before changing sessions.",
        "error",
      );
      return { cancel: true };
    }
    try {
      await presence.publish(event.targetSessionFile, !event.targetSessionFile, signal);
      if (!owns(current)) return { cancel: true };
    } catch (error) {
      if (owns(current) && ctx.hasUI)
        ctx.ui.notify(`pi-sync could not protect the next session: ${safeTerminalText(errorMessage(error))}`, "error");
      return { cancel: true };
    }
    // Another handler can still cancel the SDK transition. Stay paused until
    // /reload instead of guessing that it is safe to resume while handlers run.
  };
  pi.on("session_before_switch", pauseForReplacement);
  pi.on("session_before_fork", pauseForReplacement);

  pi.on("session_shutdown", async (event, ctx) => {
    const current = sessionFor(ctx);
    if (!current) {
      if (!session) status.cleanupFor(ctx)();
      return;
    }
    if (current.shutdown) return current.shutdown.done;
    const { client, check, initialization, releaseStatus } = current;
    const canPush = owns(current);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, client.replacementSignal, AbortSignal.timeout(30_000)]);
    const isEnding = () => session === current && !signal.aborted;
    const reason = event?.reason;
    const target = event && "targetSessionFile" in event ? event.targetSessionFile : undefined;
    const done = Promise.resolve().then(async () => {
      let shutdownClient: PiDaemonClient | undefined;
      try {
        await initialization.catch(() => {});
        await check.stop();
        if (!isEnding()) return;
        await current.presence?.shutdown(target, signal);
        if (!isEnding() || !canPush || !client.ownsBinding() || reason === "reload") return;
        const endingClient = client.createShutdownClient(ctx, signal);
        shutdownClient = endingClient;
        await endingClient.setDebugPreference(client.debugEnabled);
        if (!isEnding() || !endingClient.isCurrent()) return;
        await endingClient.setBusy("shutdown", true);
        if (!isEnding() || !endingClient.isCurrent()) return;
        const attached = await endingClient.attachExisting();
        if (isEnding() && endingClient.isCurrent() && attached)
          await withPiDaemonClient(ctx, (owned) => autoPushSessions(owned, signal, loaders), undefined, endingClient);
      } catch (error) {
        if (isEnding() && client.ownsBinding()) {
          try {
            ctx.ui.notify(`pi-sync shutdown skipped: ${safeTerminalText(errorMessage(error))}`, "warning");
          } catch {
            /* SDK context was replaced. */
          }
        }
      } finally {
        if (session === current) {
          if (client.ownsBinding()) {
            try {
              attention.reset(ctx);
            } catch {
              /* Cleanup never depends on an active SDK context. */
            }
          }
        }
        try {
          await client.disposeForShutdown(reason, target);
        } finally {
          try {
            await shutdownClient?.disposeForShutdown(reason, target);
          } finally {
            controller.abort();
            releaseStatus();
            if (session === current) session = undefined;
          }
        }
      }
    });
    current.shutdown = { abort: controller, done };
    // Cancel old dialogs/settings work now, while the SDK context is still active.
    current.abort.abort(new DOMException("Session shutting down", "AbortError"));
    await done;
  });
}
export type { SyncDependencies } from "./sync/sync-loaders.js";
