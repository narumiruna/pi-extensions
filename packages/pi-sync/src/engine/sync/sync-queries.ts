import { createSyncBackend, type SyncBackendFactory } from "../backends/backend-factory.js";
import { HISTORY_PREVIEW_LIMIT, type SyncBackend } from "../backends/sync-backend.js";
import type { CommandOptions } from "../commands/command-types.js";
import { type EngineContext as ExtensionCommandContext, engineHost, type QueryScope } from "../host.js";
import { syncSessionsSelected } from "../policy/directory.js";
import {
  loadConfig,
  loadConfigForCheck,
  syncCheckConfigFingerprint,
  syncSessionsWarnings,
} from "../settings/config.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { portableSnapshot } from "../snapshot/local-fields.js";
import { resolvedSnapshotOptionsForContext } from "../snapshot/session-paths.js";
import { createSnapshot, scanSnapshot } from "../snapshot/snapshot.js";
import type { SnapshotCaptureLimits } from "../snapshot/snapshot-capture-limit.js";
import type { SnapshotOptions } from "../snapshot/snapshot-types.js";
import { withLock } from "../state/lock.js";
import { describeLock } from "../state/lock-policy.js";
import { inspectOperationAvailability, transferRecoveryNotice } from "../state/operation-availability.js";
import { readStateForConfig } from "../state/sync-state-store.js";
import { safeTerminalText } from "../text.js";
import { captureMutationOwner } from "./mutation-owner.js";
import { readRemoteSnapshot } from "./remote-snapshot.js";
import { currentOwner } from "./review.js";
import { throwIfAborted } from "./signals.js";
import { differenceSummary } from "./sync-decision.js";
import { errorMessage } from "./sync-errors.js";
import { inspectSync } from "./sync-inspection.js";
import { rollback } from "./sync-mutations.js";

function queryScope(config: AnySyncConfig): QueryScope {
  return {
    setupName: config.setupName,
    connectionName: config.connectionName,
    include: [...config.include],
    exclude: config.exclude && [...config.exclude],
    reinclude: config.reinclude && [...config.reinclude],
    scope: config.scope,
    sessions: syncSessionsSelected(config),
  };
}

async function operationChecks(
  config: AnySyncConfig | undefined,
  warnings: string[],
  checks: string[],
  reportFree = false,
) {
  const operation = await inspectOperationAvailability();
  switch (operation.kind) {
    case "free":
      if (operation.abandoned) {
        checks.push(
          `Operation lock: owner exited. ${describeLock(operation.abandoned)} The next transfer rechecks the lock.`,
        );
      } else if (reportFree) checks.push("Operation lock: free");
      break;
    case "live":
      checks.push(`Operation lock: held by ${describeLock(operation.lock, "owner")} Wait, then retry.`);
      break;
    case "busy":
      warnings.push(
        `Operation lock: guard active. ${operation.lock ? describeLock(operation.lock) : "Lock metadata unavailable."} Wait, then retry.`,
      );
      break;
    case "unverified":
      warnings.push(
        `Operation lock: owner unverified. ${describeLock(operation.lock)} Check process access, then retry.`,
      );
      break;
    case "recoverable-stale":
      warnings.push(
        `Operation lock: stale. ${describeLock(operation.lock)} Verify no remote write is pending before /sync unlock --stale. This does not recover a merge.`,
      );
      break;
    case "recoverable-unreadable":
      warnings.push(
        "Operation lock: unreadable. Verify no sync or remote write is pending before /sync unlock --stale.",
      );
      break;
    case "inspection-error":
      warnings.push("Operation lock: check failed. Verify access, then retry.");
      break;
  }
  const recovery = config && transferRecoveryNotice(config, operation);
  if (recovery) warnings.push(recovery.message);
}

export async function status(
  ctx: ExtensionCommandContext,
  options: CommandOptions,
  factory: SyncBackendFactory = createSyncBackend,
) {
  const config = await loadConfig(options.setup);
  throwIfAborted(options.signal);
  engineHost().status(ctx, `checking ${config.setupName}`, { activity: "checking" });
  const { head, selectionState, localChanged, remoteChanged, localFiles, firstSync, destination, capability } =
    await inspectSync(
      config,
      await resolvedSnapshotOptionsForContext(ctx, config, options.signal),
      options.signal,
      factory,
    );
  throwIfAborted(options.signal);

  const warnings = syncSessionsWarnings(config);
  const checks: string[] = [];
  await operationChecks(config, warnings, checks);
  throwIfAborted(options.signal);
  const reports = await engineHost().reports();
  throwIfAborted(options.signal);
  engineHost().status(ctx, undefined);
  engineHost().notify(
    ctx,
    reports.status({
      scope: queryScope(config),
      destination,
      capability,
      localFiles,
      firstSync,
      localChanged,
      remoteChanged,
      head: head && { snapshotId: head.snapshotId, machine: head.machine, createdAt: head.createdAt },
      selection: selectionState,
      warnings,
      checks,
    }),
    localChanged || remoteChanged || selectionState?.kind === "different" || warnings.length > 0 ? "warning" : "info",
    "report",
  );
}

export async function diff(
  ctx: ExtensionCommandContext,
  options: CommandOptions,
  factory: SyncBackendFactory = createSyncBackend,
) {
  const config = await loadConfig(options.setup);
  throwIfAborted(options.signal);
  engineHost().status(ctx, `checking ${config.setupName}`, { activity: "checking" });
  const { local, remote, lines, warnings, selectionState } = await captureDiffComparison(
    ctx,
    config,
    options.signal,
    factory,
  );
  const reports = await engineHost().reports();
  throwIfAborted(options.signal);
  engineHost().status(ctx, undefined);
  const level = warnings.length > 0 || selectionState?.kind === "different" ? "warning" : "info";
  engineHost().notify(ctx, reports.diff(lines, differenceSummary(local, remote)), level);
}

export async function captureDiffComparison(
  ctx: ExtensionCommandContext,
  config: AnySyncConfig,
  signal?: AbortSignal,
  factory: SyncBackendFactory = createSyncBackend,
  limits?: { local: SnapshotCaptureLimits; remoteBytes: number },
) {
  const backend = await factory(config);
  throwIfAborted(signal);
  const snapshotOptions = await resolvedSnapshotOptionsForContext(ctx, config, signal);
  throwIfAborted(signal);
  const local = portableSnapshot(
    await createSnapshot(config.snapshotIdentity, snapshotOptions, limits?.local),
    config.localFields,
  );
  throwIfAborted(signal);
  const { snapshot: remote, selectionState } = await readRemoteSnapshot(backend, config, signal, {
    allowSelectionDifference: true,
    sessionDir: snapshotOptions.sessionDir,
    maxBytes: limits?.remoteBytes,
  });
  throwIfAborted(signal);
  const warnings = syncSessionsWarnings(config);
  const reports = await engineHost().reports();
  throwIfAborted(signal);
  return {
    local,
    remote: remote && portableSnapshot(remote, remote.localFields),
    warnings,
    selectionState,
    lines: reports.comparison(queryScope(config), backend.destination, selectionState, warnings),
  };
}

export async function doctor(
  ctx: ExtensionCommandContext,
  options: CommandOptions,
  factory: SyncBackendFactory = createSyncBackend,
) {
  const attention: string[] = [];
  const localChecks: string[] = [];
  let config: AnySyncConfig | undefined;
  let snapshotOptions: SnapshotOptions | undefined;
  let backend: SyncBackend | undefined;

  try {
    config = await loadConfig(options.setup);
    throwIfAborted(options.signal);
    snapshotOptions = await resolvedSnapshotOptionsForContext(ctx, config, options.signal);
    throwIfAborted(options.signal);
    backend = await factory(config);
    throwIfAborted(options.signal);
    localChecks.push("Configuration: OK");
    attention.push(...syncSessionsWarnings(config));
  } catch (error) {
    throwIfAborted(options.signal);
    attention.push(`Configuration: ${safeTerminalText(errorMessage(error))}`);
  }

  if (config && snapshotOptions) {
    const local = await createSnapshot(config.snapshotIdentity, snapshotOptions);
    throwIfAborted(options.signal);
    const secrets = scanSnapshot(local);
    if (secrets.length > 0) {
      attention.push(
        "Secret scan: possible secrets found",
        ...secrets.map((secret) => `  - ${safeTerminalText(secret)}`),
      );
    } else {
      localChecks.push(
        `Secret scan: OK (${local.files.length + (local.files.length === 1 ? " file" : " files")} checked)`,
      );
    }
  } else localChecks.push("Secret scan: skipped without a valid content policy");

  await operationChecks(config, attention, localChecks, true);
  throwIfAborted(options.signal);

  const storageChecks: string[] = [];
  if (backend) {
    const diagnostics = await backend.diagnose(options.signal);
    throwIfAborted(options.signal);
    for (const diagnostic of diagnostics) {
      if (diagnostic.key === "s3-config" && diagnostic.level === "info") continue;
      const finding = safeTerminalText(diagnostic.message.replaceAll("\n", " "));
      (diagnostic.level === "info" ? storageChecks : attention).push(finding);
    }
  }
  const reports = await engineHost().reports();
  throwIfAborted(options.signal);
  engineHost().notify(
    ctx,
    reports.doctor({
      scope: config && queryScope(config),
      storage: backend && { destination: backend.destination, capability: backend.capability },
      attention,
      localChecks,
      storageChecks,
    }),
    attention.length > 0 ? "warning" : "info",
    "report",
  );
}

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
  const { withManualTransferLock } = await import("./transfer-lock.js");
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
