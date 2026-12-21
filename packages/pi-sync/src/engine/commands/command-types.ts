import type { ForegroundTransferIntent } from "../foreground-transfer.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import type { AgentAcceptance } from "../sync/agent-request.js";
import type { StartupTimings } from "../sync/startup-timings.js";

export interface CommandOptions {
  yes: boolean;
  force: boolean;
  stale: boolean;
  silent: boolean;
  reload: boolean;
  auto: boolean;
  setup?: string;
  automaticAction?: "startup-pull" | "startup-sync" | "shutdown-push" | "shutdown-sync";
  automaticFingerprint?: string;
  startupRetry?: boolean;
  recoveryOnly?: boolean;
  publicationReviewFingerprint?: string;
  signal?: AbortSignal;
  onCommit?: () => void;
  noteDebugOutcome?: (outcome: "blocked" | "cancelled" | "skipped") => void;
  startupTimings?: StartupTimings;
  agentAcceptance?: AgentAcceptance;
  background?: { validate(config?: AnySyncConfig): void; reserve?(key: string, signal?: AbortSignal): Promise<void> };
  agentRetryRefusal?: boolean;
  validateAgentRetryPolicy?: (config: AnySyncConfig) => void;
  directionalAction?: {
    intent?: ForegroundTransferIntent;
    validate(config: AnySyncConfig): void;
    checkpoint?(fingerprint: string): Promise<void>;
    notifySuccess?(message: string): void;
  };
  args: string[];
}

export interface CommandArgumentCompletion {
  value: string;
  label: string;
  description?: string;
}
