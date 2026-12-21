import { syncSessionsSelected } from "../policy/directory.js";
import type { SyncSelectionConfig } from "../policy/include.js";
import type { LifecycleSettings, ShutdownAction, StartupAction } from "./settings-types.js";

export function lifecycleActions(config: LifecycleSettings & SyncSelectionConfig & { sessions?: boolean }): {
  onStartup: StartupAction;
  onShutdown: ShutdownAction;
  legacy: boolean;
} {
  const { onStartup, onShutdown, automatic, automaticTransfer } = config;
  if (onStartup !== undefined && onShutdown !== undefined) return { onStartup, onShutdown, legacy: false };
  const selection =
    config.scope === "agent-directory" && config.include === undefined
      ? { ...config, include: config.sessions ? ["sessions"] : [] }
      : config;
  return {
    onStartup: automaticTransfer ? "sync" : automatic ? "check" : "off",
    onShutdown: automatic && syncSessionsSelected(selection) ? "push" : "off",
    legacy: true,
  };
}
