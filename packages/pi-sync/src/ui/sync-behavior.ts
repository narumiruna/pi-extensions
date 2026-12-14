import type { ShutdownAction, StartupAction } from "../settings/settings-types.js";

export const STARTUP_LABELS: Record<StartupAction, string> = {
  off: "Off",
  check: "Check only",
  pull: "Pull only",
  sync: "Sync",
};

export const SHUTDOWN_LABELS: Record<ShutdownAction, string> = {
  off: "Off",
  push: "Push only",
  sync: "Sync",
};

export const STARTUP_DESCRIPTION =
  "Off skips startup checks and transfers. Check only compares without transferring. Pull only downloads changes if this device has no unsynced changes; it never uploads. Sync tries a two-way transfer at idle.";

export const SHUTDOWN_DESCRIPTION =
  "Off skips transfers. Push only uploads selected changes without replacing local files. Sync tries a two-way transfer only if no other registered Pi is using this agent directory. Otherwise it skips, without falling back to Push.";

export const LIFECYCLE_COMPATIBILITY =
  "These actions require settings version 10 for the entire file. Older Pi Sync clients and daemons cannot read any setup in it. Upgrade them before saving. Remote snapshots are unchanged.";
