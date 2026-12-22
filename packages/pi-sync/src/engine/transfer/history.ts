import { createSyncBackend, type SyncBackendFactory } from "../backends/backend-factory.js";
import { HISTORY_PREVIEW_LIMIT } from "../backends/sync-backend.js";
import type { CommandOptions } from "../commands/command-types.js";
import { type EngineContext as ExtensionCommandContext, engineHost } from "../host.js";
import { loadConfig, loadConfigForCheck, syncCheckConfigFingerprint } from "../settings/config.js";
import { withLock } from "../state/lock.js";
import { readStateForConfig } from "../state/sync-state-store.js";
import { captureMutationOwner } from "../sync/mutation-owner.js";
import { currentOwner } from "../sync/review.js";
import { rollback } from "./sync-rollback.js";

export async function history(
  ctx: ExtensionCommandContext,
  options: CommandOptions,
  factory: SyncBackendFactory = createSyncBackend,
  validateJob?: () => void,
  beforeWrite?: (signal: AbortSignal) => Promise<boolean>,
) {
  const { signal } = options;
  const validateSession = captureMutationOwner(ctx, signal);
  const validateOwner = () => {
    validateJob?.();
    validateSession();
  };
  validateOwner();
  const config = await loadConfig(options.setup, signal);
  validateOwner();
  const backend = await factory(config);
  validateOwner();
  const entries = await backend.listHistory(signal);
  validateOwner();
  const interactive = ctx.hasUI && (ctx.mode === "tui" || ctx.mode === "rpc");
  const repair =
    interactive && !options.auto && config.backend.type === "webdav"
      ? backend.repairActiveHistory?.bind(backend)
      : undefined;
  const head = repair
    ? await backend.readHead(signal).catch(() => {
        validateOwner();
        engineHost().operationNotice(ctx, { kind: "history-repair-unavailable" });
        return undefined;
      })
    : undefined;
  validateOwner();
  const repairHead = head && !entries.some((entry) => entry.snapshotRef === head.snapshotRef) ? head : undefined;
  const snapshots = entries.slice(-HISTORY_PREVIEW_LIMIT).reverse();
  const lastApplied = await readStateForConfig(config)
    .then((state) => state.lastAppliedSnapshot)
    .catch(() => undefined);
  validateOwner();
  const previewRollback = interactive && ctx.mode === "tui" && !options.auto;
  const selected = await engineHost().history(
    ctx,
    {
      setupName: config.setupName,
      snapshots: snapshots.map(({ snapshotRef, snapshotId, createdAt, machine, syncSessions }) => ({
        snapshotRef,
        snapshotId,
        createdAt,
        machine,
        syncSessions,
      })),
      lastApplied,
      currentSnapshot: repair ? head?.snapshotId : snapshots[0]?.snapshotId,
      repair: Boolean(repairHead),
      previewRollback,
    },
    signal,
    validateOwner,
  );
  validateOwner();
  if (selected === "repair" && repairHead && repair) {
    const validateRepairOwner = () => {
      validateOwner();
      if (!ctx.hasUI || (ctx.mode !== "tui" && ctx.mode !== "rpc"))
        throw new Error("History repair no longer has an observable TUI or RPC client.");
    };
    validateRepairOwner();
    const fingerprint = syncCheckConfigFingerprint(config);
    const confirmed = await engineHost().review(
      ctx,
      {
        kind: "history-repair",
        setupName: config.setupName,
        destination: backend.destination,
        snapshot: repairHead.snapshotId,
      },
      signal,
      currentOwner(validateRepairOwner),
    );
    validateRepairOwner();
    if (confirmed !== true) return;
    const validateSettings = async () => {
      validateRepairOwner();
      const current = await loadConfigForCheck(options.setup, signal);
      validateRepairOwner();
      if (syncCheckConfigFingerprint(current) !== fingerprint)
        throw new Error("The sync setup settings changed. Reopen History before repairing it.");
    };
    if (beforeWrite && !(await beforeWrite(signal ?? new AbortController().signal))) return;
    const repaired = await withLock("history repair", async () => {
      const { requireNoPendingPublication } = await import("../recovery/publication-recovery.js");
      await requireNoPendingPublication(config);
      await validateSettings();
      validateRepairOwner();
      return repair(repairHead, {
        signal,
        validateOwner: validateRepairOwner,
        validateSettings,
        onCommit: options.onCommit,
      });
    });
    validateRepairOwner();
    engineHost().operationNotice(ctx, { kind: "history-repair", repaired });
    return;
  }
  if (
    !previewRollback ||
    typeof selected !== "number" ||
    !Number.isInteger(selected) ||
    selected < 0 ||
    selected >= snapshots.length
  )
    return;
  const snapshot = snapshots[selected];
  if (!snapshot) return;
  const { withManualTransferLock } = await import("../sync/transfer-lock.js");
  await withManualTransferLock(
    ctx,
    "rollback",
    options,
    (signal) => {
      validateOwner();
      return rollback(ctx, { ...options, signal, args: [snapshot.snapshotRef], yes: false }, factory, {
        backendIdentity: backend.identity,
        setup: config.setupName,
      });
    },
    beforeWrite,
  );
}
