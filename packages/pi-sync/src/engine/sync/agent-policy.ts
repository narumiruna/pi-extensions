import type { CommandOptions } from "../commands/command-types.js";
import { checkSessionWrite, type EngineContext, engineHost } from "../host.js";
import { syncCheckConfigFingerprint } from "../settings/config.js";
import { lifecycleActions } from "../settings/lifecycle.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { SyncPeerError } from "./sync-errors.js";

export function startupTransferEnabled(config: AnySyncConfig) {
  const { onStartup } = lifecycleActions(config);
  return onStartup === "pull" || onStartup === "sync";
}

export class AutomaticStop extends Error {
  constructor(
    readonly kind: "waiting" | "skipped" | "unverified" | "recovery",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

type WriterStage = "startup-preflight" | "manual" | "write";

export async function hasSyncPeer(stage: WriterStage = "startup-preflight") {
  const probe = engineHost().hasOtherProcess;
  try {
    if (!probe) throw new Error("Pi session presence is unavailable.");
    const busy = await probe();
    if (typeof busy !== "boolean") throw new Error("Unknown Pi session presence.");
    return busy;
  } catch (cause) {
    if (stage === "manual") throw new SyncPeerError("preflight", { cause });
    throw new AutomaticStop("unverified", "Cannot verify Pi session presence.", { cause });
  }
}

export async function requireSyncWriter(stage: WriterStage, validate?: () => void, targets: readonly string[] = []) {
  await hasSyncPeer(stage);
  validate?.();
  if (!targets.length) return;
  try {
    await checkSessionWrite(targets);
  } catch (error) {
    validate?.();
    if (stage === "manual") throw error;
    if (!(error instanceof SyncPeerError))
      throw new AutomaticStop("unverified", "Cannot verify Pi session presence.", { cause: error });
    throw new AutomaticStop(stage === "startup-preflight" ? "waiting" : "skipped", error.message, { cause: error });
  }
  validate?.();
}

export function authorizeAutomatic(
  ctx: EngineContext,
  options: CommandOptions,
  config: AnySyncConfig,
  operation: "sync" | "push" | "pull",
) {
  if (!options.auto && !options.automaticAction) return;
  options.signal?.throwIfAborted();
  const { onStartup, onShutdown } = lifecycleActions(config);
  const action = options.automaticAction;
  const authorized =
    (action === "startup-pull" && operation === "pull" && onStartup === "pull") ||
    (action === "startup-sync" && operation === "sync" && onStartup === "sync") ||
    (action === "shutdown-push" && operation === "push" && onShutdown === "push") ||
    (action === "shutdown-sync" && operation === "sync" && onShutdown === "sync");
  if (
    !authorized ||
    !options.auto ||
    !options.yes ||
    options.force ||
    options.reload ||
    options.stale ||
    options.setup !== undefined ||
    options.recoveryOnly ||
    options.directionalAction ||
    options.agentAcceptance ||
    options.agentRetryRefusal ||
    !ctx.hasUI ||
    (ctx.mode !== "tui" && ctx.mode !== "rpc") ||
    (action.startsWith("startup-") && !ctx.isIdle()) ||
    syncCheckConfigFingerprint(config) !== options.automaticFingerprint
  )
    throw new Error("Automatic transfer is not authorized for this action, setup or session.");
}

export const AGENT_TIMEOUT_MS = 20_000;
export const AGENT_INPUT_BYTES = 24 * 1024;
export const AGENT_OUTPUT_BYTES = 16 * 1024;
export const AGENT_MAX_TOKENS = 8192;
export const AGENT_MAX_UNITS = 16;
export const AGENT_MAX_ATTEMPTS = 2;
