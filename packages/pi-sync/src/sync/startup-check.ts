import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfigForCheck, syncCheckConfigFingerprint } from "../settings/config.js";
import { isMissingConfigError } from "../settings/config-errors.js";
import { lifecycleActions } from "../settings/lifecycle.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { snapshotOptionsForContext } from "../snapshot/session-paths.js";
import { withStateDirectoryAccess } from "../state/state-directory.js";
import type { SyncAttentionController } from "../ui/sync-attention.js";
import { setSyncStatus } from "../ui/sync-status.js";
import { safeTerminalText } from "../ui/terminal-text.js";
import { AutomaticStop, requireAutomaticWriter, startupTransferEnabled } from "./agent-policy.js";
import { assertAutomaticRecoveryCleared } from "./local-recovery.js";
import { combineSignals, throwIfAborted } from "./signals.js";
import { createStartupTimings, type StartupTimingPublisher } from "./startup-timings.js";
import { errorMessage } from "./sync-errors.js";
import type { SyncLoaders } from "./sync-loaders.js";

/** One owned task per extension session, never keyed by the shared headless UI. */
export function createStartupCheck(
  loaders: SyncLoaders,
  attention: SyncAttentionController,
  timeoutMs = 30_000,
  publish?: StartupTimingPublisher,
) {
  let active:
    | {
        controller: AbortController;
        promise: Promise<void>;
        owner: ExtensionContext["sessionManager"];
        transfer: boolean;
      }
    | undefined;

  type Deferred = {
    ctx: ExtensionContext;
    signal: AbortSignal;
    identity: string;
    deadline: number;
    peer: boolean;
    logTimings?: (report: string) => void;
  };
  let pending: Deferred | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function clearPending() {
    clearTimeout(expiry);
    pending = undefined;
  }
  function defer(queued: Deferred) {
    clearPending();
    pending = queued;
    const expire = () => {
      if (pending !== queued) return;
      clearPending();
      if (!queued.signal.aborted) setSyncStatus(queued.ctx, "sync skipped", { activity: "blocked", reason: "busy" });
    };
    const remaining = queued.deadline - Date.now();
    if (remaining <= 0) return expire();
    expiry = setTimeout(expire, remaining);
    expiry.unref();
    if (queued.peer) setSyncStatus(queued.ctx, "sync waiting", { activity: "retry", reason: "busy" });
  }

  const controllerApi = {
    async interrupt(ctx: ExtensionContext) {
      const task = active;
      if (!task?.transfer || task.owner !== ctx.sessionManager) return;
      task.controller.abort(new DOMException("Agent became busy", "AbortError"));
      await task.promise;
    },
    settled(ctx: ExtensionContext) {
      const queued = pending;
      if (!queued || active || queued.ctx.sessionManager !== ctx.sessionManager || !ctx.isIdle()) return;
      clearPending();
      if (queued.signal.aborted) return;
      if (Date.now() >= queued.deadline) {
        setSyncStatus(ctx, "sync skipped", { activity: "blocked", reason: "busy" });
        return;
      }
      controllerApi.start(ctx, queued.signal, undefined, queued.logTimings, queued);
    },
    start(
      ctx: ExtensionContext,
      sessionSignal: AbortSignal,
      initialConfig?: AnySyncConfig,
      logTimings?: (report: string) => void,
      queued?: Deferred,
    ) {
      if (!ctx.hasUI || sessionSignal.aborted || (ctx.mode !== "tui" && ctx.mode !== "rpc")) return;
      const deadline = queued?.deadline ?? Date.now() + timeoutMs;
      if (initialConfig && startupTransferEnabled(initialConfig) && !ctx.isIdle()) {
        defer({
          ctx,
          signal: sessionSignal,
          identity: syncCheckConfigFingerprint(initialConfig),
          deadline,
          peer: false,
          logTimings,
        });
        return;
      }
      if (active) throw new Error("Previous startup check has not been drained.");
      const timings = createStartupTimings(publish);
      const controller = new AbortController();
      const signal = combineSignals(sessionSignal, controller.signal);
      const task = {
        controller,
        owner: ctx.sessionManager,
        promise: Promise.resolve(),
        transfer: Boolean(queued || (initialConfig && startupTransferEnabled(initialConfig))),
      };
      active = task;
      const isCurrent = () => !sessionSignal.aborted && active === task && task.owner === ctx.sessionManager;
      const timer = setTimeout(
        () => controller.abort(new DOMException("Startup check timed out", "TimeoutError")),
        queued ? Math.max(0, deadline - Date.now()) : timeoutMs,
      );
      timer.unref();
      let config: AnySyncConfig | undefined;
      let checking = false;
      let stopped = false;
      let retryStarted = false;
      let committed = false;
      let waiting: "peer" | "idle" | undefined;
      let stopKind: AutomaticStop["kind"] | undefined;
      const cancelled = () => signal.aborted && controller.signal.reason?.name !== "TimeoutError";
      async function publishResult() {
        if (cancelled()) return setSyncStatus(ctx, undefined);
        const latest = await loadConfigForCheck().catch(() => undefined);
        if (!isCurrent()) return;
        if (cancelled()) return setSyncStatus(ctx, undefined);
        if (!config || !latest || syncCheckConfigFingerprint(latest) !== syncCheckConfigFingerprint(config))
          return attention.reset(ctx);
        if (waiting && !signal.aborted) {
          attention.clearObservation();
          if (waiting === "idle") setSyncStatus(ctx, undefined);
          return defer({
            ctx,
            signal: sessionSignal,
            identity: syncCheckConfigFingerprint(config),
            deadline,
            peer: waiting === "peer",
            logTimings,
          });
        }
        if (stopKind === "recovery")
          return setSyncStatus(ctx, "sync recovery", { activity: "blocked", reason: "repair" });
        if (stopKind === "skipped" || stopKind === "unverified")
          return setSyncStatus(ctx, "sync skipped", {
            activity: "blocked",
            reason: stopKind === "skipped" ? "busy" : "unknown",
          });
        await attention.publish(ctx, sessionSignal);
      }
      // Handle every detached rejection here; Pi's awaited event runner cannot catch it.
      task.promise = Promise.resolve()
        .then(async () => {
          try {
            throwIfAborted(signal);
            if (queued) {
              checking = true;
              setSyncStatus(ctx, "sync ...", { activity: "checking" });
            }
            config = initialConfig ?? (await loadConfigForCheck(undefined, signal));
            task.transfer = startupTransferEnabled(config);
            throwIfAborted(signal);
            const captured = config;
            const identity = syncCheckConfigFingerprint(captured);
            const { onStartup } = lifecycleActions(captured);
            if (onStartup === "off" || (queued && identity !== queued.identity)) {
              if (queued) attention.clearObservation();
              return;
            }
            if (queued?.peer) {
              await assertAutomaticRecoveryCleared(config);
              await requireAutomaticWriter("startup-preflight");
              throwIfAborted(signal);
              retryStarted = true;
            }
            if (!checking) setSyncStatus(ctx, "sync ...", { activity: "checking" });
            checking = true;
            const { inspectSync } = await timings.measure("inspection import", () => loaders.inspection());
            throwIfAborted(signal);
            const currentConfig = await loadConfigForCheck(undefined, signal);
            throwIfAborted(signal);
            if (syncCheckConfigFingerprint(currentConfig) !== identity) return;
            const inspection = await timings.measure("inspection and guards", () =>
              inspectSync(captured, snapshotOptionsForContext(ctx, captured), signal, undefined, timings),
            );
            throwIfAborted(signal);
            const { readStateForConfig, syncStateFingerprint } = await import("../state/sync-state-store.js");
            throwIfAborted(signal);
            if (!isCurrent()) return;
            const latest = await loadConfigForCheck(undefined, signal);
            throwIfAborted(signal);
            if (syncCheckConfigFingerprint(latest) !== identity) return;
            const state = await withStateDirectoryAccess(() => readStateForConfig(latest));
            throwIfAborted(signal);
            if (syncStateFingerprint(state) !== inspection.stateIdentity || !isCurrent()) return;
            attention.observe({
              setupName: captured.setupName,
              configIdentity: identity,
              checkedAt: new Date().toISOString(),
              inspection,
              automaticTransfer: startupTransferEnabled(captured),
            });
            if (
              task.transfer &&
              (onStartup !== "pull" || (!inspection.localChanged && inspection.remoteChanged)) &&
              !inspection.firstSync &&
              inspection.head &&
              inspection.selectionState?.kind === "same"
            ) {
              const operations = await timings.measure("operations import", () => loaders.operations());
              throwIfAborted(signal);
              const transferConfig = await loadConfigForCheck(undefined, signal);
              throwIfAborted(signal);
              if (!isCurrent() || syncCheckConfigFingerprint(transferConfig) !== identity) return;
              if (!ctx.isIdle()) {
                if (!retryStarted) waiting = "idle";
                return;
              }
              const run = onStartup === "pull" ? operations.pull : operations.syncBoth;
              const outcome = await timings.measure("automatic transfer", () =>
                run(ctx, {
                  automaticAction: onStartup === "pull" ? "startup-pull" : "startup-sync",
                  args: [],
                  yes: true,
                  force: false,
                  stale: false,
                  silent: true,
                  reload: false,
                  auto: true,
                  automaticFingerprint: identity,
                  signal,
                  startupTimings: timings,
                  onCommit: () => {
                    committed = true;
                    attention.clearObservation();
                  },
                }),
              );
              throwIfAborted(signal);
              if (!isCurrent()) return;
              if (outcome === "cancelled") stopKind = "unverified";
              else attention.clearObservation();
              return;
            }
            if (ctx.mode === "rpc") attention.notifyObservation(ctx);
          } catch (error) {
            stopped = true;
            if (!isCurrent() || sessionSignal.aborted || isMissingConfigError(error)) return;
            if (cancelled()) return;
            // A settings edit invalidates failures as well as successful observations.
            if (config) {
              const latest = await loadConfigForCheck().catch(() => undefined);
              if (!isCurrent() || cancelled()) return;
              if (!latest || syncCheckConfigFingerprint(latest) !== syncCheckConfigFingerprint(config)) return;
            }
            if (error instanceof AutomaticStop) {
              stopKind = error.kind;
              if (error.kind === "recovery") {
                ctx.ui.notify(
                  `pi-sync automatic transfer stopped: ${safeTerminalText(errorMessage(error))}`,
                  "warning",
                );
                return;
              }
              if (error.kind === "waiting" && !committed && !signal.aborted) {
                if (!retryStarted) waiting = "peer";
                else stopKind = "skipped";
                return;
              }
            }
            ctx.ui.notify(
              config && startupTransferEnabled(config)
                ? `pi-sync automatic transfer stopped: ${safeTerminalText(errorMessage(error))}. Run /sync to review or reconcile retained recovery evidence. No resources were reloaded.`
                : `pi-sync startup check skipped: ${safeTerminalText(errorMessage(error))}. Use View differences in /sync, or ask Pi to recheck in Debug mode. No startup transfer was performed.`,
              "warning",
            );
          } finally {
            clearTimeout(timer);
            if (isCurrent() && checking) await publishResult();
            if (isCurrent()) {
              timings.publish(
                ctx,
                config?.debug ?? false,
                sessionSignal,
                "background startup",
                signal.aborted || stopped ? "stopped" : "completed",
                logTimings,
              );
            }
            if (active === task) active = undefined;
          }
        })
        .catch(() => {
          // UI teardown can itself throw. No unhandled rejection or retained timer.
          clearTimeout(timer);
          if (active === task) active = undefined;
        });
    },
    async stop() {
      const queued = pending;
      clearPending();
      if (queued?.peer && !queued.signal.aborted) setSyncStatus(queued.ctx, undefined);
      const task = active;
      if (!task) return;
      task.controller.abort(new DOMException("Startup check cancelled", "AbortError"));
      // Drain the actual work, including child/ref cleanup, before foreground guards.
      await task.promise;
    },
  };
  return controllerApi;
}
