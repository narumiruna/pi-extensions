import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfigForCheck, syncCheckConfigFingerprint } from "../settings/config.js";
import { isMissingConfigError } from "../settings/config-errors.js";
import { lifecycleActions } from "../settings/lifecycle.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { snapshotOptionsForContext } from "../snapshot/session-paths.js";
import { withStateDirectoryAccess } from "../state/state-directory.js";
import { type SyncAttentionController, showStartupDeferral } from "../ui/sync-attention.js";
import { setSyncStatus } from "../ui/sync-status.js";
import { safeTerminalText } from "../ui/terminal-text.js";
import { AutomaticStop, hasSyncPeer, startupTransferEnabled } from "./agent-policy.js";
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
    owner: ExtensionContext["sessionManager"];
    sessionId: string;
    signal: AbortSignal;
    identity: string;
    deadline: number;
    reason: "idle" | "peer";
    withdraw?: () => void;
    logTimings?: (report: string) => void;
  };
  let pending: Deferred | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function clearPending() {
    clearTimeout(expiry);
    pending?.signal.removeEventListener("abort", cancelPending);
    pending = undefined;
  }
  function cancelPending() {
    const queued = pending;
    clearPending();
    if (queued && queued.sessionId === queued.owner.getSessionId()) queued.withdraw?.();
  }
  function expire(ctx: ExtensionContext, queued: Deferred) {
    if (pending !== queued) return;
    clearPending();
    if (queued.signal.aborted || queued.owner.getSessionId() !== queued.sessionId) return;
    if (queued.reason === "peer") queued.withdraw?.();
    else setSyncStatus(ctx, "sync skipped", { activity: "blocked", reason: "busy" });
  }
  function defer(ctx: ExtensionContext, queued: Deferred) {
    clearPending();
    pending = queued;
    queued.signal.addEventListener("abort", cancelPending, { once: true });
    const remaining = queued.deadline - performance.now();
    if (remaining <= 0) return expire(ctx, queued);
    expiry = setTimeout(() => expire(ctx, queued), Math.ceil(remaining)).unref();
    if (queued.reason === "peer" && !queued.withdraw) queued.withdraw = showStartupDeferral(ctx);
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
      if (!queued || active || queued.owner !== ctx.sessionManager) return;
      if (queued.signal.aborted || queued.sessionId !== ctx.sessionManager.getSessionId()) return clearPending();
      if (performance.now() >= queued.deadline) return expire(ctx, queued);
      if (!ctx.hasUI || (ctx.mode !== "tui" && ctx.mode !== "rpc")) return cancelPending();
      if (!ctx.isIdle()) return;
      clearPending();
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
      const deadline = queued?.deadline ?? performance.now() + timeoutMs;
      const owner = ctx.sessionManager;
      const sessionId = owner.getSessionId();
      if (initialConfig && startupTransferEnabled(initialConfig) && !ctx.isIdle()) {
        defer(ctx, {
          owner,
          sessionId,
          signal: sessionSignal,
          identity: syncCheckConfigFingerprint(initialConfig),
          reason: "idle",
          deadline,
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
        owner,
        promise: Promise.resolve(),
        transfer: Boolean(queued || (initialConfig && startupTransferEnabled(initialConfig))),
      };
      active = task;
      const isCurrent = () =>
        !sessionSignal.aborted && active === task && owner === ctx.sessionManager && owner.getSessionId() === sessionId;
      const checkOwner = () => {
        throwIfAborted(signal);
        if (!isCurrent()) throw new DOMException("Session changed", "AbortError");
      };
      const timeout = () => controller.abort(new DOMException("Startup check timed out", "TimeoutError"));
      let timer = setTimeout(timeout, Math.max(0, Math.ceil(deadline - performance.now()))).unref();
      let config: AnySyncConfig | undefined;
      let checking = false;
      let stopped = false;
      const deferred = queued?.reason === "peer";
      const withdraw = () => {
        if (owner.getSessionId() === sessionId) queued?.withdraw?.();
      };
      if (deferred) signal.addEventListener("abort", withdraw, { once: true });
      let retryStarted = false;
      let committed = false;
      let waiting: Deferred["reason"] | undefined;
      let waitDeadline = deadline;
      let stopKind: AutomaticStop["kind"] | undefined;
      const cancelled = () => signal.aborted && controller.signal.reason?.name !== "TimeoutError";
      async function publishResult() {
        if (cancelled()) return deferred && !retryStarted ? withdraw() : setSyncStatus(ctx, undefined);
        const latest = await loadConfigForCheck().catch(() => undefined);
        if (!isCurrent()) return;
        if (cancelled()) return deferred && !retryStarted ? withdraw() : setSyncStatus(ctx, undefined);
        if (!config || !latest || syncCheckConfigFingerprint(latest) !== syncCheckConfigFingerprint(config))
          return attention.reset(ctx);
        if (waiting && !signal.aborted) {
          if (waiting === "idle") {
            attention.clearObservation();
            setSyncStatus(ctx, undefined);
          }
          return defer(ctx, {
            owner,
            sessionId,
            signal: sessionSignal,
            identity: syncCheckConfigFingerprint(config),
            deadline: waitDeadline,
            reason: waiting,
            withdraw: queued?.withdraw,
            logTimings,
          });
        }
        if (deferred && !retryStarted && stopKind === "skipped") return queued.withdraw?.();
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
            checkOwner();
            if (queued) {
              checking = true;
              if (!deferred) setSyncStatus(ctx, "sync ...", { activity: "checking" });
            }
            config = initialConfig ?? (await loadConfigForCheck(undefined, signal));
            checkOwner();
            task.transfer = startupTransferEnabled(config);
            const captured = config;
            const identity = syncCheckConfigFingerprint(captured);
            const { onStartup } = lifecycleActions(captured);
            if (onStartup === "off" || (queued && identity !== queued.identity)) {
              if (queued) attention.clearObservation();
              return;
            }
            if (deferred) {
              await assertAutomaticRecoveryCleared(config);
              checkOwner();
              const peer = await hasSyncPeer();
              checkOwner();
              if (performance.now() >= deadline) {
                stopKind = "skipped";
                return;
              }
              if (peer || !ctx.isIdle()) {
                waiting = "peer";
                return;
              }
              retryStarted = true;
              clearTimeout(timer);
              timer = setTimeout(timeout, timeoutMs).unref();
            }
            if (!checking || retryStarted) setSyncStatus(ctx, "sync ...", { activity: "checking" });
            checking = true;
            const { inspectSync } = await timings.measure("inspection import", () => loaders.inspection());
            checkOwner();
            const currentConfig = await loadConfigForCheck(undefined, signal);
            checkOwner();
            if (syncCheckConfigFingerprint(currentConfig) !== identity || (retryStarted && !ctx.isIdle())) return;
            const inspection = await timings.measure("inspection and guards", () =>
              inspectSync(captured, snapshotOptionsForContext(ctx, captured), signal, undefined, timings),
            );
            checkOwner();
            const { readStateForConfig, syncStateFingerprint } = await import("../state/sync-state-store.js");
            checkOwner();
            const latest = await loadConfigForCheck(undefined, signal);
            checkOwner();
            if (syncCheckConfigFingerprint(latest) !== identity) return;
            const state = await withStateDirectoryAccess(() => readStateForConfig(latest));
            checkOwner();
            if (syncStateFingerprint(state) !== inspection.stateIdentity) return;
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
              checkOwner();
              const transferConfig = await loadConfigForCheck(undefined, signal);
              checkOwner();
              if (syncCheckConfigFingerprint(transferConfig) !== identity) return;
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
                  startupRetry: retryStarted,
                  signal,
                  startupTimings: timings,
                  onCommit: () => {
                    committed = true;
                    if (isCurrent()) attention.clearObservation();
                  },
                }).catch((error: unknown) => {
                  if (error instanceof AutomaticStop && error.kind === "waiting" && !committed)
                    return "deferred" as const;
                  throw error;
                }),
              );
              checkOwner();
              if (outcome === "deferred") {
                if (retryStarted) stopKind = "skipped";
                else {
                  waiting = "peer";
                  waitDeadline = performance.now() + timeoutMs;
                }
              } else if (outcome === "cancelled") stopKind = "unverified";
              else attention.clearObservation();
              return;
            }
            if (ctx.mode === "rpc") attention.notifyObservation(ctx);
          } catch (error) {
            stopped = true;
            if (!isCurrent() || sessionSignal.aborted || isMissingConfigError(error)) return;
            if (cancelled()) return;
            if (deferred && !retryStarted && signal.aborted) {
              stopKind = "skipped";
              return;
            }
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
            }
            ctx.ui.notify(
              config && startupTransferEnabled(config)
                ? `pi-sync automatic transfer stopped: ${safeTerminalText(errorMessage(error))}. Run /sync to review or reconcile retained recovery evidence. No resources were reloaded.`
                : `pi-sync startup check skipped: ${safeTerminalText(errorMessage(error))}. Use View differences in /sync, or ask Pi to recheck in Debug mode. No startup transfer was performed.`,
              "warning",
            );
          } finally {
            signal.removeEventListener("abort", withdraw);
            clearTimeout(timer);
            if (isCurrent() && checking) await publishResult();
            if (isCurrent()) {
              timings.publish(
                ctx,
                config?.debug ?? false,
                sessionSignal,
                "background startup",
                signal.aborted || stopped || waiting || stopKind ? "stopped" : "completed",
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
      cancelPending();
      const task = active;
      if (!task) return;
      task.controller.abort(new DOMException("Startup check cancelled", "AbortError"));
      // Drain the actual work, including child/ref cleanup, before foreground guards.
      await task.promise;
    },
  };
  return controllerApi;
}
