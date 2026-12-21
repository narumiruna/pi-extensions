import type { ForegroundTransferIntent } from "../foreground-transfer.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import type { StartupTimings } from "../sync/startup-timings.js";

export interface CommandArguments {
  args: string[];
  yes: boolean;
  force: boolean;
  stale: boolean;
  setup?: string;
}

export interface CommandOptions extends CommandArguments {
  silent: boolean;
  reload: boolean;
  auto: boolean;
  automaticAction?: "startup-pull" | "startup-sync" | "shutdown-push" | "shutdown-sync";
  automaticFingerprint?: string;
  startupRetry?: boolean;
  recoveryOnly?: boolean;
  publicationReviewFingerprint?: string;
  signal?: AbortSignal;
  onCommit?: () => void;
  noteDebugOutcome?: (outcome: "blocked" | "cancelled" | "skipped") => void;
  startupTimings?: StartupTimings;
  background?: { validate(config?: AnySyncConfig): void };
  directionalAction?: {
    intent?: ForegroundTransferIntent;
    validate(config: AnySyncConfig): void;
    checkpoint?(fingerprint: string): Promise<void>;
    notifySuccess?(message: string): void;
  };
}

export interface CommandArgumentCompletion {
  value: string;
  label: string;
  description?: string;
}
