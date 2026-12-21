import type { PublicationCapability, RemoteHistoryEntry } from "./backends/sync-backend.js";
import type { DiffReviewStatus } from "./diff-review-types.js";
import type { RemoteSelectionState } from "./policy/selection.js";

export interface EngineSession {
  getSessionFile?(): string | undefined;
  getSessionId?(): string;
  getCwd?(): string;
  getSessionDir?(): string;
  usesDefaultSessionDir?(): boolean;
}
export interface EngineContext {
  cwd: string;
  mode: "tui" | "rpc" | "json" | "print";
  hasUI: boolean;
  sessionManager: EngineSession;
  isIdle(): boolean;
  reload?(): Promise<void>;
  protectedSessionFiles?: readonly string[];
  currentSessionFiles?(): Promise<readonly string[]>;
}

export type SyncStatusPresentation =
  | {
      activity:
        | "idle"
        | "checking"
        | "working"
        | "pushing"
        | "pulling"
        | "resolving"
        | "local-change"
        | "remote-change"
        | "review";
      reason?: never;
    }
  | { activity: "retry" | "blocked"; reason: SyncStatusReason };

export type SyncStatusReason =
  "temp" | "busy" | "stale" | "auth" | "storage" | "review" | "model" | "limit" | "unknown" | "repair";

export interface TransferChange {
  path: string;
  action: "Add" | "Update" | "Delete";
}

export interface ChangeReview {
  setupName: string;
  destination: string;
  scope?: "agent-directory";
  exclude?: readonly string[];
  reinclude?: readonly string[];
  sessions: boolean;
  includesSessions: boolean;
  changes: readonly TransferChange[];
}

export interface MergeReview {
  setupName: string;
  destination: string;
  local: TransferChange[];
  remote: TransferChange[];
  publish: boolean;
  sessions: boolean;
  groups: readonly { paths: readonly string[] }[];
  sources: ReadonlyMap<string, string>;
  capability: PublicationCapability;
}

export type ReviewRequest =
  | (ChangeReview & {
      kind: "push";
      intent: "normal" | "force" | "refreshed";
      source: string;
      fileCount: number;
      latest?: string;
      selectionChanged: boolean;
      skipSecretScan: boolean;
      preserved: number;
    })
  | (ChangeReview & {
      kind: "pull" | "rollback";
      force: boolean;
      snapshot: string;
      protectedCount: number;
      caseCleanup: boolean;
    })
  | (MergeReview & { kind: "merge" })
  | { kind: "conflict"; content: string }
  | { kind: "field-migration"; fields: readonly string[] }
  | { kind: "reload" }
  | { kind: "history-repair"; setupName: string; destination: string; snapshot: string }
  | { kind: "document"; title: string; content: string; confirmationLabel: string };

export interface HistoryRequest {
  setupName: string;
  snapshots: readonly RemoteHistoryEntry[];
  lastApplied?: string;
  currentSnapshot?: string;
  repair: boolean;
  previewRollback: boolean;
}

export type OperationNotice =
  | { kind: "conflicts"; remaining: number }
  | { kind: "history-repair-unavailable" }
  | { kind: "history-repair"; repaired: boolean }
  | { kind: "rollback-cancelled" }
  | {
      kind: "rollback";
      setupName: string;
      target: string;
      snapshotId: string;
      backup: string;
      warnings: readonly string[];
    }
  | { kind: "held"; message: string }
  | { kind: "missing" | "unreadable" | "live" | "changed" }
  | { kind: "removed"; previous: "stale" | "unreadable" };

export type DifferenceRow = { path: string; status: DiffReviewStatus };
export type DifferenceSummary =
  | { localCount: number; remoteCount: number; remoteId: string; rows: readonly DifferenceRow[] }
  | { localId: string; paths: readonly string[] };

export interface QueryScope {
  setupName: string;
  connectionName: string;
  include: readonly string[];
  exclude?: readonly string[];
  reinclude?: readonly string[];
  scope?: "agent-directory";
  sessions: boolean;
}

export interface QueryReports {
  diff(lines: readonly string[], comparison: DifferenceSummary): string;
  comparison(
    scope: QueryScope,
    destination: string,
    selection: RemoteSelectionState | undefined,
    warnings: readonly string[],
  ): string[];
  status(input: {
    scope: QueryScope;
    destination: string;
    capability: PublicationCapability;
    localFiles: number;
    firstSync: boolean;
    localChanged: boolean;
    remoteChanged: boolean;
    head?: { snapshotId: string; machine: string; createdAt: string };
    selection?: RemoteSelectionState;
    warnings: readonly string[];
    checks: readonly string[];
  }): string;
  doctor(input: {
    scope?: QueryScope;
    storage?: { destination: string; capability: PublicationCapability };
    attention: readonly string[];
    localChecks: readonly string[];
    storageChecks: readonly string[];
  }): string;
}

export interface EngineInteractions {
  reports(): Promise<QueryReports>;
  notify(ctx: EngineContext, message: string, level: "info" | "warning" | "error", layout?: "report"): void;
  operationNotice(ctx: EngineContext, notice: OperationNotice): void;
  status(ctx: EngineContext, value: string | undefined, presentation?: SyncStatusPresentation): void;
  review(
    ctx: EngineContext,
    request: ReviewRequest,
    signal: AbortSignal | undefined,
    isCurrent: () => boolean,
  ): Promise<boolean>;
  chooseConflict(
    ctx: EngineContext,
    groups: readonly { count: number; paths: readonly string[] }[],
    signal: AbortSignal | undefined,
    validate: () => void,
  ): Promise<number | undefined>;
  resolveConflict(
    ctx: EngineContext,
    signal: AbortSignal | undefined,
    validate: () => void,
  ): Promise<"local" | "remote" | undefined>;
  history(
    ctx: EngineContext,
    request: HistoryRequest,
    signal: AbortSignal | undefined,
    validate: () => void,
  ): Promise<number | "repair" | undefined>;
}

export interface ConfigAuthority {
  read(repair?: boolean): Promise<import("./settings/config-file.js").LocalConfigDocument | undefined>;
  update<T extends Record<string, unknown>>(
    fallback: T,
    update: (value: T) => T,
    validate: (value: Record<string, unknown>) => void,
    signal?: AbortSignal,
  ): Promise<T>;
  create(value: Record<string, unknown>, signal?: AbortSignal): Promise<void>;
  replace(
    document: import("./settings/config-file.js").LocalConfigDocument,
    value: Record<string, unknown>,
  ): Promise<void>;
}
export interface EngineHost extends EngineInteractions {
  root(): string;
  config?: ConfigAuthority;
  allowConfigMigration?(): boolean;
  validateWrite?(): void;
  hasOtherProcess?(): Promise<boolean>;
  mutate<T>(target: string, action: () => Promise<T>): Promise<T>;
  reserveTargets?<T>(targets: readonly string[], action: () => Promise<T>): Promise<T>;
  checkSessionWrite?(targets: readonly string[]): Promise<void>;
  protectSessionWrite?<T>(targets: readonly string[], action: () => Promise<T>): Promise<T>;
}
let host: EngineHost | undefined;
export function configureEngineHost(value: EngineHost) {
  host = value;
}
export function engineHost(): EngineHost {
  if (!host) throw new Error("Synchronization engine host is not configured.");
  return host;
}
export function getEngineRoot() {
  return engineHost().root();
}
export function withEngineMutationQueue<T>(target: string, action: () => Promise<T>) {
  return engineHost().mutate(target, action);
}
export async function checkSessionWrite(targets: readonly string[]) {
  if (targets.length) await engineHost().checkSessionWrite?.(targets);
}
export function withSessionWriteProtection<T>(targets: readonly string[], action: () => Promise<T>) {
  const protect = engineHost().protectSessionWrite;
  return protect && targets.length ? protect(targets, action) : action();
}
