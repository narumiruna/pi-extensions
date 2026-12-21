import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { loadSettingsConfig, syncCheckConfigFingerprint } from "../engine/settings/config.js";
import { lifecycleActions } from "../engine/settings/lifecycle.js";
import { updateSyncSetup } from "../engine/settings/settings-management.js";
import type { AnySyncConfig } from "../engine/settings/settings-types.js";
import { captureMutationOwner } from "../engine/sync/sync-local.js";
import { safeTerminalText } from "../engine/text.js";
import { legacyShutdownDescription } from "./automatic-sync-summary.js";
import { SHUTDOWN_DESCRIPTION, SHUTDOWN_LABELS, STARTUP_DESCRIPTION, STARTUP_LABELS } from "./sync-behavior.js";

export function lifecycleRows(config: AnySyncConfig) {
  const actions = lifecycleActions(config);
  return [
    {
      id: "onStartup",
      label: "On startup",
      description: `This setup, next session start in TUI/RPC. ${STARTUP_DESCRIPTION}`,
      currentValue: STARTUP_LABELS[actions.onStartup],
      action: "onStartup" as const,
    },
    {
      id: "onShutdown",
      label: "On shutdown",
      description: `${actions.legacy ? legacyShutdownDescription(config) : "This setup, on quit in TUI/RPC, with or without sessions."} ${SHUTDOWN_DESCRIPTION}`,
      currentValue: SHUTDOWN_LABELS[actions.onShutdown],
      action: "onShutdown" as const,
    },
  ];
}

export async function editLifecycleAction(
  ctx: ExtensionCommandContext,
  config: AnySyncConfig,
  field: "onStartup" | "onShutdown",
  signal: AbortSignal,
) {
  const validate = captureMutationOwner(ctx, signal);
  const expectedConfigFingerprint = syncCheckConfigFingerprint(config);
  const active = await loadSettingsConfig();
  validate();
  if (active.setupName !== config.setupName || syncCheckConfigFingerprint(active) !== expectedConfigFingerprint)
    throw new Error("Current sync setup changed while Settings was open; reopen Settings.");
  const current = lifecycleActions(config);
  const name = safeTerminalText(config.setupName);
  const keepPush = current.legacy && field === "onStartup" && current.onShutdown === "push";
  const hints: string[] = [];
  if (current.legacy) {
    if (field === "onShutdown") {
      hints.push(
        `On startup: ${STARTUP_LABELS[current.onStartup]}. Shutdown runs only on quit, even without sessions.`,
      );
    } else if (keepPush) {
      hints.push("Push only will no longer require sessions.");
    } else {
      hints.push("On shutdown stays Off.");
    }
    if (active.settingsVersion < 10) hints.push("Saving upgrades the whole file to v10. Older clients cannot read it.");
  }
  const choose = async <Action extends string>(label: string, labels: Record<Action, string>, value: Action) => {
    const options = (Object.keys(labels) as Action[]).map((key) => ({
      key,
      label: keepPush ? `${labels[key]} + Push only on quit` : labels[key],
    }));
    const choice = await ctx.ui.select(
      [`${label} for “${name}” · Current: ${labels[value]} · Select to save`, ...hints].join("\n"),
      options.map((option) => option.label),
      { signal },
    );
    validate();
    return options.find((option) => option.label === choice)?.key;
  };
  const onStartup =
    field === "onStartup" ? await choose("On startup", STARTUP_LABELS, current.onStartup) : current.onStartup;
  const onShutdown =
    field === "onShutdown" ? await choose("On shutdown", SHUTDOWN_LABELS, current.onShutdown) : current.onShutdown;
  if (!onStartup || !onShutdown) return;
  if (!current.legacy && current.onStartup === onStartup && current.onShutdown === onShutdown) return;
  const startup = STARTUP_LABELS[onStartup];
  const shutdown = SHUTDOWN_LABELS[onShutdown];
  ctx.ui.notify("Saving Pi Sync setting…", "info");
  await updateSyncSetup(
    config.setupName,
    (setup) => {
      validate();
      delete setup.sync.automatic;
      delete setup.sync.automaticTransfer;
      setup.sync.onStartup = onStartup;
      setup.sync.onShutdown = onShutdown;
      return setup;
    },
    { expectedActiveSetup: true, expectedConfigFingerprint, signal },
  );
  validate();
  ctx.ui.notify(`Saved for “${name}”. On startup: ${startup}. On shutdown: ${shutdown}. No transfer started.`, "info");
}
