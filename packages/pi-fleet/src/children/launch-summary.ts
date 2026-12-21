import { safeTerminalLine } from "../safe-text.js";
import { type FleetTerminal, terminalDefinition } from "../terminals/registry.js";
import type { SpawnSessionResult } from "./launch-types.js";

export const SPLIT_DIRECTIONS = ["right", "down", "left", "up"] as const;

export function launchTarget(terminal: FleetTerminal) {
  const { label, mode, attachCommand } = terminalDefinition(terminal);
  const detached = mode === "detached";
  const description = detached ? `detached ${label} session` : label;
  return { label, detached, description, attachCommand };
}

export function spawnNotificationText(result: SpawnSessionResult): string {
  const { label, detached } = launchTarget(result.terminal);
  if (detached) return spawnResultText(result);
  return `Pi session ${safeTerminalLine(result.name ?? result.sessionId)} is ready in ${label}.`;
}

export function spawnResultText(result: SpawnSessionResult): string {
  const { label, detached, description, attachCommand } = launchTarget(result.terminal);
  const id = safeTerminalLine(result.sessionId);
  const name = result.name && safeTerminalLine(result.name);
  const identity = name ? `${name} (session ID: ${id})` : id;
  const task = result.kickoffAccepted ? "Its first task was accepted." : "No first task was sent.";
  const terminal = detached ? `a ${description}` : label;
  const ready = `Pi session ${identity} is ready in ${terminal} (${safeTerminalLine(result.cwd)}). ${task}`;
  return attachCommand ? `${ready}\nAttach: ${attachCommand(result.terminalId)}` : ready;
}
