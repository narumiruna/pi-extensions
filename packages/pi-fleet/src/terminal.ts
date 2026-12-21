export const FLEET_TERMINALS = ["tmux", "ghostty", "zellij", "herdr", "rex", "zmx"] as const;
export type FleetTerminal = (typeof FLEET_TERMINALS)[number];
export type FleetTerminalPreference = "auto" | FleetTerminal;
export type TerminalSplitDirection = "right" | "down" | "left" | "up";

export const TERMINAL_CHECK_FAILURES = [
  "not_detected",
  "unsupported_platform",
  "invalid_terminal_context",
  "command_failed",
  "output_limit",
  "invalid_version",
  "version_too_old",
  "probe_failed",
] as const;
export type TerminalCheckFailure = (typeof TERMINAL_CHECK_FAILURES)[number];

export function terminalCheckError(error: Error, reason: TerminalCheckFailure): Error {
  return Object.assign(error, { terminalCheckFailure: reason });
}

export function terminalCheckFailure(error: unknown): TerminalCheckFailure {
  const reason = error instanceof Error && "terminalCheckFailure" in error ? error.terminalCheckFailure : undefined;
  return TERMINAL_CHECK_FAILURES.find((known) => known === reason) ?? "probe_failed";
}

const TMUX_PANE_ID = /^%\d{1,20}$/u;
const ZELLIJ_PANE_ID = /^\d{1,20}$/u;
const HERDR_PANE_ID = /^w[0-9A-Za-z]{1,20}:p[0-9A-Za-z]{1,20}$/u;
export const REX_BLOCK_ID = /^block:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

interface LaunchOptions {
  cwd: string;
  launcherCommand: string;
  environment: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  isCurrent(): boolean;
}

interface LaunchResult {
  terminalId: string;
  version: string;
}

export interface FleetTerminalPort {
  assertAvailable(signal?: AbortSignal): Promise<string>;
  spawnSplit(options: LaunchOptions & { direction: TerminalSplitDirection }): Promise<LaunchResult>;
}

export interface DetachedTerminalPort {
  assertAvailable(signal?: AbortSignal): Promise<string>;
  spawnDetached(options: LaunchOptions): Promise<LaunchResult>;
}

export function isDetachedTerminal(terminal: FleetTerminal): terminal is "zmx" {
  return terminal === "zmx";
}

export const ZMX_PREFIX = /^(?:[A-Za-z0-9_.][A-Za-z0-9_.-]{0,31})?$/u;

export function zmxAttachCommand(terminalId: string): string {
  const match = /^(.*)pifleet-[0-9a-f]{24}$/u.exec(terminalId);
  if (!match || !ZMX_PREFIX.test(match[1])) throw new Error("Invalid Pi Fleet zmx session name");
  return `${match[1] ? "env -u ZMX_SESSION_PREFIX " : ""}zmx attach ${terminalId}`;
}

export function isFleetTerminal(value: unknown): value is FleetTerminal {
  return FLEET_TERMINALS.some((terminal) => terminal === value);
}

export function normalizeTerminal(value: unknown): FleetTerminal {
  if (isFleetTerminal(value)) return value;
  throw new Error("Pi Fleet terminal must be tmux, ghostty, zellij, herdr, rex, or zmx");
}

export function resolveTerminalPreference(
  preference: FleetTerminalPreference,
  environment: Readonly<NodeJS.ProcessEnv>,
): FleetTerminal {
  if (preference !== "auto") return normalizeTerminal(preference);
  if (environment.TMUX && TMUX_PANE_ID.test(environment.TMUX_PANE ?? "")) return "tmux";
  if (environment.ZELLIJ && ZELLIJ_PANE_ID.test(environment.ZELLIJ_PANE_ID ?? "")) {
    return "zellij";
  }
  if (environment.HERDR_ENV === "1" && HERDR_PANE_ID.test(environment.HERDR_PANE_ID ?? "")) {
    return "herdr";
  }
  if (REX_BLOCK_ID.test(environment.REX_BLOCK ?? "")) return "rex";
  if (environment.TERM_PROGRAM === "ghostty") return "ghostty";
  const session = environment.ZMX_SESSION;
  if (session?.trim() && session !== "." && session !== ".." && !/[\p{Cc}/]/u.test(session)) return "zmx";
  throw terminalCheckError(
    new Error(
      "Pi Fleet could not detect a supported terminal for defaultTerminal auto; run inside tmux, Zellij, Herdr, Rex, Ghostty, or zmx, or pin defaultTerminal in Settings",
    ),
    "not_detected",
  );
}

export function terminalLabel(terminal: FleetTerminal): string {
  switch (terminal) {
    case "tmux":
      return "tmux";
    case "ghostty":
      return "Ghostty";
    case "zellij":
      return "Zellij";
    case "herdr":
      return "Herdr";
    case "rex":
      return "Rex";
    case "zmx":
      return "zmx";
  }
}

export function terminalPreferenceLabel(preference: FleetTerminalPreference): string {
  return preference === "auto" ? "Automatic" : terminalLabel(preference);
}
