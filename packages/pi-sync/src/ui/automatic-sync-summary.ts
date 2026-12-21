import { lifecycleActions } from "../engine/settings/lifecycle.js";
import type {
  AnySyncConfig,
  ShutdownAction,
  StartupAction,
  SyncPolicySettings,
} from "../engine/settings/settings-types.js";
import { SHUTDOWN_LABELS, STARTUP_LABELS } from "./sync-behavior.js";

export function lifecycleSummary(config: AnySyncConfig | SyncPolicySettings) {
  const { onStartup, onShutdown, legacy } = lifecycleActions(config);
  const condition = legacy ? (config.automatic ? " (legacy: push requires sessions)" : " (legacy: push disabled)") : "";
  return [`On startup: ${STARTUP_LABELS[onStartup]}`, `On shutdown: ${SHUTDOWN_LABELS[onShutdown]}${condition}`];
}

export function lifecycleDetails(config: AnySyncConfig) {
  const { onStartup, onShutdown, legacy } = lifecycleActions(config);
  return [
    ...lifecycleSummary(config),
    ...(legacy && config.automatic ? [legacyShutdownDescription(config)] : []),
    ...(!legacy && onShutdown !== "off" ? ["On quit only, for all selected content, with or without sessions."] : []),
    ...lifecycleEffects(onStartup, onShutdown),
  ];
}

function lifecycleEffects(onStartup: StartupAction, onShutdown: ShutdownAction) {
  const effects: string[] = [];
  if (onStartup === "pull")
    effects.push(
      "Pull only can replace or delete local files. It never uploads and stops if local changes are pending.",
    );
  if (onShutdown === "push")
    effects.push("Push only can replace or delete remote files. It never applies remote changes locally.");
  if (onStartup === "sync" || onShutdown === "sync")
    effects.push("Sync can upload, replace or delete selected files on either side. Resources do not reload.");
  if (onShutdown === "sync")
    effects.push(
      "Shutdown Sync skips if it cannot verify session protection or a required write conflicts with a live session. It never falls back to Push.",
    );
  return effects;
}

export function legacyShutdownDescription(config: AnySyncConfig) {
  return config.automatic
    ? "Legacy: Pi can push all selected content only when sessions are selected, on quit or when starting, resuming or forking a session. Reload skips the push."
    : "Legacy: shutdown push is disabled, even with sessions selected.";
}
