import type { LockFile } from "./state-types.js";

export const LOCK_GUARD_STALE_MS = 30_000;
export const LOCK_GUARD_UPDATE_MS = 10_000;

const localCommands = new Set([
  "pull",
  "sync-check",
  "recovery",
  "agent-claim",
  "agent-validate",
  "agent-cache-read",
  "agent-cache-save",
  "continuous-owner",
  "continuous-state",
  "continuous-journal",
  "continuous-check",
  "continuous-result",
]);

export function supportsRecovery(command: string) {
  return localCommands.has(command) || command === "push" || command === "sync" || command === "rollback";
}

export function canReclaim(lock: LockFile) {
  return lock.version === 2 ? supportsRecovery(lock.command) : localCommands.has(lock.command);
}

export function describeLock(lock: LockFile, format: "command" | "owner" = "command") {
  const command = lock.command.replace(/\p{Cc}/gu, "");
  const label = supportsRecovery(command) || command === "history repair" ? command : "unknown operation";
  const seconds = Math.floor((Date.now() - Date.parse(lock.startedAt)) / 1000);
  const age =
    !Number.isFinite(seconds) || seconds < 0
      ? "unknown"
      : seconds < 60
        ? `${seconds}s`
        : `${Math.floor(seconds / 60)}m`;
  const owner = format === "owner" ? `PID ${lock.pid} (${label})` : `${label} (pid ${lock.pid})`;
  return `${owner}. Lock age: ${age}.`;
}
