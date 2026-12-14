import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { loadSettingsConfig, syncCheckConfigFingerprint } from "../settings/config.js";
import { lifecycleActions } from "../settings/lifecycle.js";
import { updateSyncSetup } from "../settings/settings-management.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { captureMutationOwner } from "../sync/sync-local.js";
import { syncSessionsSelected } from "../sync/sync-policy.js";
import { legacyShutdownDescription, lifecycleEffects } from "./automatic-sync-summary.js";
import { backendStorageDescription } from "./manager-state.js";
import { formatDirectoryRules } from "./setup/directory-rules.js";
import { saveReviewedDraft } from "./setup/setup-review.js";
import {
  LIFECYCLE_COMPATIBILITY,
  SHUTDOWN_DESCRIPTION,
  SHUTDOWN_LABELS,
  STARTUP_DESCRIPTION,
  STARTUP_LABELS,
} from "./sync-behavior.js";
import { safeTerminalText } from "./terminal-text.js";

export function lifecycleRows(config: AnySyncConfig) {
  const actions = lifecycleActions(config);
  return [
    {
      id: "onStartup",
      label: "On startup",
      description: `This setup, next session start in TUI/RPC. ${STARTUP_DESCRIPTION} Review before saving.`,
      currentValue: STARTUP_LABELS[actions.onStartup],
      action: "onStartup" as const,
    },
    {
      id: "onShutdown",
      label: "On shutdown",
      description: `${actions.legacy ? legacyShutdownDescription(config) : "This setup, on quit in TUI/RPC, with or without sessions."} ${SHUTDOWN_DESCRIPTION} Review before saving.`,
      currentValue: SHUTDOWN_LABELS[actions.onShutdown],
      action: "onShutdown" as const,
    },
  ];
}

export async function reviewLifecycleAction(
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
  const choose = async <Action extends string>(label: string, labels: Record<Action, string>, value: Action) => {
    const options = Object.keys(labels) as Action[];
    const choice = await ctx.ui.select(
      `${label} for “${name}” · Current: ${labels[value]}\nReview both actions before saving.`,
      options.map((key) => labels[key]),
      { signal },
    );
    validate();
    return options.find((key) => labels[key] === choice);
  };
  const onStartup =
    field === "onStartup" ? await choose("On startup", STARTUP_LABELS, current.onStartup) : current.onStartup;
  const onShutdown =
    field === "onShutdown" ? await choose("On shutdown", SHUTDOWN_LABELS, current.onShutdown) : current.onShutdown;
  if (!onStartup || !onShutdown) return;
  if (!current.legacy && current.onStartup === onStartup && current.onShutdown === onShutdown) return;
  const startup = STARTUP_LABELS[onStartup];
  const shutdown = SHUTDOWN_LABELS[onShutdown];
  const saved = await saveReviewedDraft(
    ctx,
    "Review startup and shutdown",
    [
      `Sync setup: ${name}`,
      `On startup: ${STARTUP_LABELS[current.onStartup]} → ${startup}`,
      `On shutdown: ${SHUTDOWN_LABELS[current.onShutdown]} → ${shutdown}${current.legacy && onShutdown === "push" ? " (now even without sessions)" : ""}`,
      ...(current.legacy ? [legacyShutdownDescription(config), LIFECYCLE_COMPATIBILITY] : []),
      "After saving: startup applies at the next session start. Shutdown runs only on quit, not on new, resume, fork or reload.",
      "Shutdown actions apply to all selected content even without sessions. Saving does not add sessions or start a transfer.",
      ...lifecycleEffects(onStartup, onShutdown),
      "Automatic transfers require an accepted baseline and matching selection. Publishing requires a lease or verified conditional writes, including on R2/S3.",
      `Storage: ${backendStorageDescription(config)}`,
      `Sessions: ${syncSessionsSelected(config) ? "On" : "Off"}`,
      ...(config.scope
        ? ["Scope: Pi agent directory, including future eligible files"]
        : formatDirectoryRules("Included paths", config.include)),
      ...formatDirectoryRules("Excluded paths", config.exclude ?? []),
      ...(config.scope ? formatDirectoryRules("Re-included paths", config.reinclude ?? []) : []),
      ...(config.localFields?.length ? formatDirectoryRules("Machine-local fields", config.localFields) : []),
      ...(config.skipSecretScan ? ["Secret scan is disabled for all setups on this device."] : []),
    ],
    current.legacy && onShutdown === "push" ? "Save both and authorize Push only" : "Save both actions",
    (saveSignal) =>
      updateSyncSetup(
        config.setupName,
        (setup) => {
          validate();
          delete setup.sync.automatic;
          delete setup.sync.automaticTransfer;
          setup.sync.onStartup = onStartup;
          setup.sync.onShutdown = onShutdown;
          return setup;
        },
        { expectedActiveSetup: true, expectedConfigFingerprint, signal: saveSignal },
      ),
    signal,
  );
  if (!saved) return;
  validate();
  ctx.ui.notify(`Saved for “${name}”. On startup: ${startup}. On shutdown: ${shutdown}. No transfer started.`, "info");
}
