import type { CommandOptions } from "../src/commands/command-types.js";
import { loadConfig, syncCheckConfigFingerprint } from "../src/engine/settings/config.js";

export async function shutdownPushOptions(): Promise<CommandOptions> {
  return { ...(await startupSyncOptions()), automaticAction: "shutdown-push" };
}

export async function startupSyncOptions(): Promise<CommandOptions> {
  return {
    ...mergeOptions,
    auto: true,
    silent: true,
    automaticAction: "startup-sync",
    automaticFingerprint: syncCheckConfigFingerprint(await loadConfig()),
  };
}

// Shared input only: consumers override fields with an object spread, never mutate this fixture.
export const mergeOptions: CommandOptions = {
  args: [],
  yes: true,
  force: false,
  stale: false,
  silent: false,
  reload: false,
  auto: false,
};
