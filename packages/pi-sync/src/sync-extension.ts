import { existsSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { completeSyncArguments, retiredSyncCommandGuidance, splitArgs } from "./commands/command.js";
import {
  createLocalOwner,
  installLocalHost,
  type LocalOwner,
  SYNC_BINDING_UNAVAILABLE,
  withLocalOwner,
} from "./runtime/local-host.js";
import { sessionPresence } from "./runtime/session-presence-binding.js";
import type { AnySyncConfig } from "./settings/settings-types.js";
import { startupTransferEnabled } from "./sync/agent-policy.js";
import { autoPushSessions, startSession } from "./sync/automatic-sync.js";
import { registerPiSyncDebug } from "./sync/debug-tool.js";
import { createStartupCheck } from "./sync/startup-check.js";
import { errorMessage } from "./sync/sync-errors.js";
import { createSyncLoaders, type SyncDependencies } from "./sync/sync-loaders.js";
import { registerStartupTimings } from "./ui/startup-timings-entry.js";
import { createSyncAttentionController } from "./ui/sync-attention.js";
import { createSyncStatusPublisher } from "./ui/sync-status.js";
import { safeTerminalText } from "./ui/terminal-text.js";

type SyncSession = {
  owner: LocalOwner;
  controller: AbortController;
  check: ReturnType<typeof createStartupCheck>;
  presence: ReturnType<typeof sessionPresence>;
  work: Set<Promise<unknown>>;
  releaseStatus?: () => void;
  initialization: Promise<AnySyncConfig | false | undefined>;
  debug: boolean;
  recovered?: boolean;
  command?: Promise<void>;
  ending?: Promise<void>;
  end?: AbortController;
};

function track<T>(current: SyncSession, operation: Promise<T>): Promise<T> {
  current.work.add(operation);
  return operation.finally(() => current.work.delete(operation));
}

async function drain(current: SyncSession) {
  await Promise.allSettled([current.initialization, current.check.stop(), ...current.work]);
}

export default function sync(pi: ExtensionAPI, dependencies: Partial<SyncDependencies> = {}) {
  installLocalHost();
  const loaders = createSyncLoaders(dependencies);
  const attention = createSyncAttentionController();
  const status = createSyncStatusPublisher(pi.events);
  const publishTimings = registerStartupTimings(pi);
  const beforeStart = new AbortController();
  let session: SyncSession | undefined;
  const sessionFor = (ctx: ExtensionContext) => (session?.owner.manager === ctx.sessionManager ? session : undefined);
  const owns = (current: SyncSession) => session === current && !current.controller.signal.aborted;
  const exposeDebug = registerPiSyncDebug(
    pi,
    (ctx) => {
      const current = sessionFor(ctx);
      if (!current?.debug || !owns(current)) return;
      return current;
    },
    (current, ctx, action) => track(current, withLocalOwner(current.owner, ctx, action)),
  );

  pi.registerCommand("sync", {
    description: "Sync Pi settings through Git, WebDAV, R2, or S3-compatible storage",
    getArgumentCompletions: completeSyncArguments,
    handler: async (args, ctx) => {
      if (!ctx.hasUI || (ctx.mode !== "tui" && ctx.mode !== "rpc"))
        throw new Error("/sync requires TUI or RPC mode so results and safety prompts are observable.");
      const [route] = splitArgs(args);
      const retired = retiredSyncCommandGuidance(route);
      if (retired) {
        ctx.ui.notify(retired, "warning");
        return;
      }
      const current = sessionFor(ctx);
      if (!current || !owns(current)) {
        if (!beforeStart.signal.aborted && route === "help") {
          const { handleCommand } = await loaders.commands();
          if (!beforeStart.signal.aborted) await handleCommand(args, ctx, beforeStart.signal, loaders, attention);
        } else ctx.ui.notify(SYNC_BINDING_UNAVAILABLE, "error");
        return;
      }
      if (current.command) {
        ctx.ui.notify("A Pi Sync command is already open.", "warning");
        return;
      }
      const reload = new AbortController();
      const signal = AbortSignal.any([current.controller.signal, reload.signal]);
      const work = Promise.resolve().then(() =>
        withLocalOwner(
          current.owner,
          ctx,
          async (owned) => {
            const ready = await current.initialization;
            if (signal.aborted) return;
            await current.check.stop();
            if (signal.aborted) return;
            if (ready === false && !["help", "diff", "history", "unlock", "migrate-state"].includes(route ?? "")) {
              owned.ui.notify(
                "Pi Sync could not verify recovery. Preserve journals and backups; use /sync diff or repair the reported startup error before /reload.",
                "error",
              );
              return;
            }
            const { handleCommand } = await loaders.commands();
            if (!signal.aborted) await handleCommand(args, owned, signal, loaders, attention);
          },
          async () => {
            reload.abort(new DOMException("Pi resource reload requested", "AbortError"));
          },
        ),
      );
      current.command = work;
      try {
        await track(current, work);
      } catch (error) {
        if (!signal.aborted && owns(current)) ctx.ui.notify(safeTerminalText(errorMessage(error)), "error");
      } finally {
        current.command = undefined;
      }
      if (reload.signal.aborted && owns(current)) await ctx.reload();
    },
  });

  pi.on("session_start", async (event, ctx) => {
    beforeStart.abort();
    const previous = session;
    previous?.controller.abort();
    previous?.end?.abort();
    const owner = createLocalOwner(ctx);
    const presence = sessionPresence(owner.root, ctx.sessionManager, event?.previousSessionFile);
    const current: SyncSession = {
      owner,
      presence,
      controller: new AbortController(),
      check: createStartupCheck(loaders, attention, 30_000, publishTimings),
      work: new Set(),
      initialization: Promise.resolve(undefined),
      debug: false,
    };
    session = current;
    const signal = current.controller.signal;
    current.initialization = Promise.resolve().then(async () => {
      if (previous) {
        await (previous.ending ?? drain(previous));
        previous.releaseStatus?.();
      }
      if (!owns(current)) return false;
      current.releaseStatus = status.start(ctx);
      attention.reset(ctx);
      return withLocalOwner(owner, ctx, async (owned) => {
        try {
          if (existsSync(owner.root)) await presence.start(signal);
          signal.throwIfAborted();
          const started = await startSession(owned, signal, publishTimings);
          signal.throwIfAborted();
          if (started.debug) {
            const { appendDebugEvent } = await import("./engine/debug-log.js");
            signal.throwIfAborted();
            owner.writeDebug = (event) => {
              appendDebugEvent(owner.root, "pi-sync", event);
            };
            if (started.report) owner.writeDebug({ event: "startup-timings", report: started.report });
          }
          current.debug = started.debug;
          current.recovered = started.recovered;
          const { config } = started;
          return config;
        } catch (error) {
          if (owns(current)) {
            current.releaseStatus?.();
            if (ctx.hasUI)
              ctx.ui.notify(`pi-sync recovery required: ${safeTerminalText(errorMessage(error))}`, "error");
          }
          return false;
        }
      });
    });
    const config = await current.initialization;
    if (!owns(current)) return;
    exposeDebug(current.debug);
    if (config && (config.automatic || startupTransferEnabled(config)))
      withLocalOwner(owner, ctx, (owned) =>
        current.check.start(
          owned,
          signal,
          config,
          owner.writeDebug ? (report) => owner.writeDebug?.({ event: "startup-timings", report }) : undefined,
        ),
      );
  });

  pi.on("agent_start", async (_event, ctx) => {
    const current = sessionFor(ctx);
    if (current && owns(current)) await current.check.interrupt(ctx);
  });
  pi.on("agent_settled", (_event, ctx) => {
    const current = sessionFor(ctx);
    if (current && owns(current)) withLocalOwner(current.owner, ctx, (owned) => current.check.settled(owned));
  });

  const pauseForReplacement = async (event: { type: string; targetSessionFile?: string }, ctx: ExtensionContext) => {
    const current = sessionFor(ctx);
    if (!current) return;
    current.controller.abort();
    await drain(current);
    if (session !== current) return { cancel: true };
    try {
      await current.presence.publish(event.targetSessionFile, !event.targetSessionFile, AbortSignal.timeout(30_000));
      if (session !== current) return { cancel: true };
    } catch (error) {
      if (session === current && ctx.hasUI) ctx.ui.notify(safeTerminalText(errorMessage(error)), "error");
      return { cancel: true };
    }
  };
  pi.on("session_before_switch", pauseForReplacement);
  pi.on("session_before_fork", pauseForReplacement);

  pi.on("session_shutdown", async (event, ctx) => {
    const current = sessionFor(ctx);
    if (!current) return;
    if (current.ending) return current.ending;
    const canPush = owns(current);
    current.controller.abort();
    const end = new AbortController();
    current.end = end;
    const signal = AbortSignal.any([end.signal, AbortSignal.timeout(30_000)]);
    const target = event && "targetSessionFile" in event ? event.targetSessionFile : undefined;
    current.ending = Promise.resolve().then(async () => {
      try {
        await drain(current);
        if (signal.aborted || session !== current) return;
        if (existsSync(current.owner.root)) await current.presence.shutdown(target, signal);
        if (
          canPush &&
          !current.recovered &&
          (await current.initialization) !== false &&
          !signal.aborted &&
          session === current &&
          event?.reason !== "reload"
        )
          await withLocalOwner(current.owner, ctx, (owned) => autoPushSessions(owned, signal));
      } catch (error) {
        if (!signal.aborted && session === current && ctx.hasUI)
          ctx.ui.notify(`pi-sync shutdown skipped: ${safeTerminalText(errorMessage(error))}`, "warning");
      } finally {
        end.abort();
        try {
          if (session === current) attention.reset(ctx);
        } finally {
          current.releaseStatus?.();
          if (session === current) session = undefined;
        }
      }
    });
    await current.ending;
  });
}
export type { SyncDependencies } from "./sync/sync-loaders.js";
