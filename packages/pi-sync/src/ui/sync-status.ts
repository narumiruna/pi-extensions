import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { OperationNotice, SyncStatusPresentation, SyncStatusReason } from "../engine/host.js";
import type { TransferErrorKind } from "../engine/transfer-errors.js";

const STATUS_KEY = "sync";

type SyncStatusContext = Pick<ExtensionContext, "hasUI" | "sessionManager" | "ui">;

export type { SyncStatusPresentation } from "../engine/host.js";

const failureReasons: Record<TransferErrorKind, SyncStatusReason> = {
  transient: "temp",
  contention: "busy",
  stale: "stale",
  authentication: "auth",
  storage: "storage",
  unsafe: "review",
  model: "model",
  budget: "limit",
  unknown: "unknown",
};

export function syncStatusFailureReason(kind: TransferErrorKind | undefined): SyncStatusReason {
  return typeof kind === "string" && Object.hasOwn(failureReasons, kind) ? failureReasons[kind] : "unknown";
}

const enabledBySession = new WeakMap<ExtensionContext["sessionManager"], boolean>();
const publishersBySession = new WeakMap<ExtensionContext["sessionManager"], StatusBinding>();
const statusesBySession = new WeakMap<ExtensionContext["sessionManager"], StatusValue>();
const connectionStatusBySession = new WeakMap<ExtensionContext["sessionManager"], StatusValue>();
const recoveryStatusBySession = new WeakMap<ExtensionContext["sessionManager"], StatusValue>();

interface StatusValue {
  value: string;
  presentation?: SyncStatusPresentation;
}

interface StatusBinding {
  update(value: string | undefined, presentation?: SyncStatusPresentation): void;
  release(): void;
}

function statusPresentation(presentation: SyncStatusPresentation | undefined): SyncStatusPresentation | undefined {
  if (!presentation) return;
  try {
    const { activity, reason } = presentation;
    if (activity === "retry" || activity === "blocked") {
      if (typeof reason === "string" && /^[a-z][a-z0-9-]{0,31}$/u.exec(reason)?.[0] === reason)
        return { activity, reason };
    } else if (
      [
        "idle",
        "checking",
        "working",
        "pushing",
        "pulling",
        "resolving",
        "local-change",
        "remote-change",
        "review",
      ].includes(activity) &&
      reason === undefined
    ) {
      return { activity };
    }
  } catch {
    // Invalid optional annotations withdraw metadata, not the readable status.
  }
  return undefined;
}

/** Optional extension-status v1 publisher; it owns no domain work or captured context. */
export function createSyncStatusPublisher(events: ExtensionAPI["events"] | undefined) {
  let active: { sessionManager: ExtensionContext["sessionManager"]; binding: StatusBinding } | undefined;
  let used = false;
  let activation = 0;
  const emit = (payload: object) => {
    try {
      events?.emit("extension-status:v1:update", payload);
    } catch {}
  };
  const bind = (ctx: SyncStatusContext): (() => void) => {
    if (!ctx.hasUI || (!active && used) || (active && active.sessionManager !== ctx.sessionManager)) return () => {};
    const { sessionManager } = ctx;
    if (active) {
      return publishersBySession.get(sessionManager) === active.binding ? active.binding.release : () => {};
    }
    const owner = activation;
    // Reserve first use before foreign cleanup can reenter this factory.
    used = true;
    publishersBySession.get(sessionManager)?.release();
    if (activation !== owner || publishersBySession.has(sessionManager)) return () => {};
    let current: ({ value: string } & SyncStatusPresentation) | undefined;
    let revision = 0;
    let unsubscribe: (() => void) | undefined;
    const isCurrent = () => publishersBySession.get(sessionManager) === binding;
    const publish = (requestId?: object) => {
      emit({
        version: 1,
        sessionManager,
        key: STATUS_KEY,
        ...(current ?? { value: undefined }),
        ...(requestId === undefined ? {} : { requestId }),
      });
    };
    const binding: StatusBinding = {
      update(value, presentation) {
        if (!isCurrent()) return;
        const owner = ++revision;
        const safePresentation = statusPresentation(presentation);
        if (!isCurrent() || revision !== owner) return;
        current = value && safePresentation ? { value, ...safePresentation } : undefined;
        publish();
      },
      release() {
        const owned = isCurrent();
        revision++;
        if (owned) {
          publishersBySession.delete(sessionManager);
          statusesBySession.delete(sessionManager);
          connectionStatusBySession.delete(sessionManager);
          recoveryStatusBySession.delete(sessionManager);
          current = undefined;
        }
        // Retire before optional callbacks; withdrawal observers cannot revive first-use binding.
        if (active?.binding === binding) active = undefined;
        const stop = unsubscribe;
        unsubscribe = undefined;
        try {
          stop?.();
        } catch {}
        if (owned && !publishersBySession.has(sessionManager)) publish();
      },
    };
    active = { sessionManager, binding };
    used = true;
    publishersBySession.set(sessionManager, binding);
    try {
      unsubscribe = events?.on("extension-status:v1:request", (payload) => {
        try {
          if (!isCurrent() || !payload || typeof payload !== "object" || Array.isArray(payload)) return;
          const {
            version,
            sessionManager: manager,
            requestId,
          } = payload as {
            version?: unknown;
            sessionManager?: unknown;
            requestId?: unknown;
          };
          if (
            !isCurrent() ||
            version !== 1 ||
            manager !== sessionManager ||
            !requestId ||
            typeof requestId !== "object"
          )
            return;
          publish(requestId);
        } catch {}
      });
    } catch {
      // Raw status remains available when optional subscription fails.
    }
    return binding.release;
  };
  return {
    bind,
    start(ctx: SyncStatusContext) {
      const owner = ++activation;
      const { sessionManager } = ctx;
      const previous = publishersBySession.get(sessionManager);
      active?.binding.release();
      if (
        activation !== owner ||
        (publishersBySession.has(sessionManager) && publishersBySession.get(sessionManager) !== previous)
      )
        return () => {};
      // Only an explicit lifecycle start can reactivate a released publisher.
      used = false;
      const release = bind(ctx);
      used = true;
      // A superseded start must not receive the newer activation's cleanup capability.
      return activation === owner ? release : () => {};
    },
    cleanupFor(ctx: SyncStatusContext) {
      return active?.sessionManager === ctx.sessionManager ? active.binding.release : () => {};
    },
  };
}

export function configureSyncStatus(ctx: SyncStatusContext, enabled: boolean) {
  enabledBySession.set(ctx.sessionManager, enabled);
  if (!enabled) {
    statusesBySession.delete(ctx.sessionManager);
    connectionStatusBySession.delete(ctx.sessionManager);
    recoveryStatusBySession.delete(ctx.sessionManager);
    renderSyncStatus(ctx);
  }
}

function renderSyncStatus(ctx: SyncStatusContext) {
  if (!ctx.hasUI) return;
  const { sessionManager } = ctx;
  const status = statusesBySession.get(sessionManager);
  const connection = connectionStatusBySession.get(sessionManager);
  const recovery = recoveryStatusBySession.get(sessionManager);
  const activity = status?.presentation?.activity;
  const normal = status && activity !== "idle" ? status : (connection ?? status);
  // Recovery explains a transfer's wait, but must not obscure confirmed failures or review.
  const current = activity === "blocked" || activity === "review" ? status : (recovery ?? normal);
  ctx.ui.setStatus(STATUS_KEY, current?.value);
  publishersBySession.get(sessionManager)?.update(current?.value, current?.presentation);
}

export function setSyncStatus(
  ctx: SyncStatusContext,
  value: string | undefined,
  presentation?: SyncStatusPresentation,
) {
  if (!ctx.hasUI || (value !== undefined && enabledBySession.get(ctx.sessionManager) === false)) return;
  const { sessionManager } = ctx;
  if (value === undefined) statusesBySession.delete(sessionManager);
  else {
    const status: StatusValue = { value };
    statusesBySession.set(sessionManager, status);
    status.presentation = statusPresentation(presentation);
    // An annotation getter can reenter publication or replace the session.
    if (statusesBySession.get(sessionManager) !== status) return;
  }
  renderSyncStatus(ctx);
}

function showOwnedStatus(
  statuses: WeakMap<ExtensionContext["sessionManager"], StatusValue>,
  ctx: SyncStatusContext,
  value: string,
  presentation: SyncStatusPresentation,
) {
  if (!ctx.hasUI || enabledBySession.get(ctx.sessionManager) === false) return (_redraw?: boolean) => {};
  const { sessionManager } = ctx;
  const status: StatusValue = { value };
  statuses.set(sessionManager, status);
  status.presentation = statusPresentation(presentation);
  if (statuses.get(sessionManager) === status) renderSyncStatus(ctx);
  return (redraw = true) => {
    if (statuses.get(sessionManager) !== status) return;
    statuses.delete(sessionManager);
    if (redraw) renderSyncStatus(ctx);
  };
}

/** Connection repair never clears or replaces a transfer or review status. */
export function showSyncConnectionStatus(ctx: SyncStatusContext, value: string, presentation: SyncStatusPresentation) {
  return showOwnedStatus(connectionStatusBySession, ctx, value, presentation);
}

export function showSyncWaitingStatus(ctx: SyncStatusContext, value: string) {
  return showOwnedStatus(statusesBySession, ctx, value, { activity: "retry", reason: "busy" });
}

export function showSyncQueueReleaseRecovery(ctx: SyncStatusContext) {
  return showOwnedStatus(recoveryStatusBySession, ctx, "sync recovering", { activity: "retry", reason: "temp" });
}

export function showOperationNotice(ctx: ExtensionContext, notice: OperationNotice) {
  switch (notice.kind) {
    case "conflicts":
      return notice.remaining === 0
        ? ctx.ui.notify("No recorded unresolved conflict groups.", "info")
        : ctx.ui.notify(
            `${notice.remaining} conflict groups remain unresolved. Review with TUI/RPC; no transfer performed.`,
            "warning",
          );
    case "history-repair-unavailable":
      return ctx.ui.notify(
        "History repair is unavailable because the active WebDAV snapshot could not be read.",
        "warning",
      );
    case "history-repair":
      return ctx.ui.notify(
        notice.repaired
          ? "Active WebDAV snapshot added to History."
          : "The active WebDAV snapshot is already in History.",
        "info",
      );
    case "rollback-cancelled":
      return ctx.ui.notify("Rollback cancelled.", "info");
    case "rollback":
      return ctx.ui.notify(
        [
          `Rolled back sync setup “${notice.setupName}” to ${notice.target}; latest: ${notice.snapshotId}. Backup: ${notice.backup}`,
          ...notice.warnings,
        ]
          .filter(Boolean)
          .join("\n"),
        notice.warnings.length > 0 ? "warning" : "info",
      );
    case "held":
      return ctx.ui.notify(notice.message, "warning");
    case "missing":
      return ctx.ui.notify("No pi-sync lock is present.", "info");
    case "unreadable":
      return ctx.ui.notify(
        "Pi-sync lock metadata is unreadable. Verify no sync or remote write is pending before /sync unlock --stale.",
        "warning",
      );
    case "live":
      return ctx.ui.notify("Lock owner is still live or cannot be verified; refusing to remove it.", "warning");
    case "changed":
      return ctx.ui.notify("Lock changed or is not stale; refusing to remove it.", "warning");
    case "removed":
      return ctx.ui.notify(
        `Removed ${notice.previous} pi-sync lock. No settings, files, sync state, or remote data were changed. This does not recover a merge.`,
        "info",
      );
  }
}
