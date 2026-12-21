import type { AnySyncConfig } from "../settings/settings-types.js";
import type { StartupTimings } from "../sync/startup-timings.js";

export interface CommandOptions {
  yes: boolean;
  force: boolean;
  stale: boolean;
  silent: boolean;
  reload: boolean;
  auto: boolean;
  setup?: string;
  automaticAction?: import("../engine/commands/command-types.js").CommandOptions["automaticAction"];
  automaticFingerprint?: string;
  startupRetry?: boolean;
  diffReviewFingerprint?: string;
  publicationReviewFingerprint?: string;
  directionalAction?: import("../engine/commands/command-types.js").CommandOptions["directionalAction"];
  signal?: AbortSignal;
  onCommit?: () => void;
  /** In-memory startup diagnostics only; never persisted or sent to a backend. */
  startupTimings?: StartupTimings;
  background?: { validate(config?: AnySyncConfig): void };
  args: string[];
}

export interface CommandArgumentCompletion {
  value: string;
  label: string;
  description?: string;
}
