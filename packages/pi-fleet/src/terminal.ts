export const TMUX_PANE_ID = /^%\d{1,20}$/u;
export const ZELLIJ_PANE_ID = /^\d{1,20}$/u;
export const HERDR_PANE_ID = /^w[0-9A-Za-z]{1,20}:p[0-9A-Za-z]{1,20}$/u;
export const REX_BLOCK_ID = /^block:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
export const ZMX_PREFIX = /^(?:[A-Za-z0-9_.][A-Za-z0-9_.-]{0,31})?$/u;

export function zmxAttachCommand(terminalId: string): string {
  const match = /^(.*)pifleet-[0-9a-f]{24}$/u.exec(terminalId);
  if (!match || !ZMX_PREFIX.test(match[1])) throw new Error("Invalid Pi Fleet zmx session name");
  return `${match[1] ? "env -u ZMX_SESSION_PREFIX " : ""}zmx attach ${terminalId}`;
}

export function stripTmuxNextPrefix(version: string): string {
  return version.replace(/^next-/u, "");
}

interface TerminalCapabilities {
  readonly label: string;
  readonly autoPriority: number;
  readonly matches: (environment: Readonly<NodeJS.ProcessEnv>) => boolean;
  readonly mode: "split" | "detached";
  readonly embedEnvironment: boolean;
  readonly diagnosis: "probe" | "context";
  readonly normalizeVersion?: (version: string) => string;
  readonly attachCommand?: (terminalId: string) => string;
  readonly versionFields?: (version: string) => { ghosttyVersion: string };
}

const TERMINALS = [
  {
    id: "tmux",
    label: "tmux",
    autoPriority: 1,
    matches: (env) => !!env.TMUX && TMUX_PANE_ID.test(env.TMUX_PANE ?? ""),
    mode: "split",
    embedEnvironment: false,
    diagnosis: "probe",
    normalizeVersion: stripTmuxNextPrefix,
  },
  {
    id: "ghostty",
    label: "Ghostty",
    autoPriority: 5,
    matches: (env) => env.TERM_PROGRAM === "ghostty",
    mode: "split",
    embedEnvironment: false,
    diagnosis: "context",
    versionFields: (version) => ({ ghosttyVersion: version }),
  },
  {
    id: "zellij",
    label: "Zellij",
    autoPriority: 2,
    matches: (env) => !!env.ZELLIJ && ZELLIJ_PANE_ID.test(env.ZELLIJ_PANE_ID ?? ""),
    mode: "split",
    embedEnvironment: true,
    diagnosis: "probe",
  },
  {
    id: "herdr",
    label: "Herdr",
    autoPriority: 3,
    matches: (env) => env.HERDR_ENV === "1" && HERDR_PANE_ID.test(env.HERDR_PANE_ID ?? ""),
    mode: "split",
    embedEnvironment: true,
    diagnosis: "probe",
  },
  {
    id: "rex",
    label: "Rex",
    autoPriority: 4,
    matches: (env) => REX_BLOCK_ID.test(env.REX_BLOCK ?? ""),
    mode: "split",
    embedEnvironment: true,
    diagnosis: "probe",
  },
  {
    id: "zmx",
    label: "zmx",
    autoPriority: 6,
    matches: ({ ZMX_SESSION: session }) =>
      !!session?.trim() && session !== "." && session !== ".." && !/[\p{Cc}/]/u.test(session),
    mode: "detached",
    embedEnvironment: true,
    diagnosis: "probe",
    attachCommand: zmxAttachCommand,
  },
] as const satisfies readonly (TerminalCapabilities & { id: string })[];

type Declaration = (typeof TERMINALS)[number];
export type TerminalDefinition = Declaration & TerminalCapabilities;
export type FleetTerminal = Declaration["id"];
export type FleetTerminalPreference = "auto" | FleetTerminal;
export const FLEET_TERMINALS: readonly FleetTerminal[] = TERMINALS.map(({ id }) => id);
const AUTO_ORDER = TERMINALS.toSorted((a, b) => a.autoPriority - b.autoPriority);

export function isFleetTerminal(value: unknown): value is FleetTerminal {
  return FLEET_TERMINALS.some((terminal) => terminal === value);
}

export function normalizeTerminal(value: unknown): FleetTerminal {
  return requireTerminal(value).id;
}

export function terminalDefinition(terminal: FleetTerminal): TerminalDefinition {
  return requireTerminal(terminal);
}

function requireTerminal(value: unknown): TerminalDefinition {
  const definition = TERMINALS.find(({ id }) => id === value);
  if (!definition) throw new Error(`Pi Fleet terminal must be ${terminalList(FLEET_TERMINALS)}`);
  return definition;
}

function terminalList(values: readonly string[]): string {
  return new Intl.ListFormat("en", { type: "disjunction" }).format(values);
}

export function resolveTerminalPreference(
  preference: FleetTerminalPreference,
  environment: Readonly<NodeJS.ProcessEnv>,
): FleetTerminal {
  if (preference !== "auto") return normalizeTerminal(preference);
  const detected = AUTO_ORDER.find((terminal) => terminal.matches(environment));
  if (detected) return detected.id;
  const supported = terminalList(AUTO_ORDER.map(({ label }) => label));
  throw terminalCheckError(
    new Error(
      `Pi Fleet could not detect a supported terminal for defaultTerminal auto; run inside ${supported}, or pin defaultTerminal in Settings`,
    ),
    "not_detected",
  );
}

export function terminalLabel(terminal: FleetTerminal): string {
  return terminalDefinition(terminal).label;
}

export function terminalPreferenceLabel(preference: FleetTerminalPreference): string {
  return preference === "auto" ? "Automatic" : terminalLabel(preference);
}

type DetachedTerminal = Extract<Declaration, { mode: "detached" }>["id"];

export function isDetachedTerminal(terminal: FleetTerminal): terminal is DetachedTerminal {
  return terminalDefinition(terminal).mode === "detached";
}

export type TerminalSplitDirection = "right" | "down" | "left" | "up";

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

export type TerminalPort = FleetTerminalPort | DetachedTerminalPort;
export type TerminalPortFor<Id extends FleetTerminal> = Id extends DetachedTerminal
  ? DetachedTerminalPort
  : FleetTerminalPort;

export class TerminalLaunchError extends Error {
  constructor(
    message: string,
    readonly splitCreated = false,
    readonly terminalId?: string,
  ) {
    super(message);
  }
}

export function isTerminalLaunchError(error: unknown): error is TerminalLaunchError {
  return error instanceof TerminalLaunchError;
}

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

export type TerminalDiagnosis = { source: "auto" | "configured" | "override" } & (
  | { backend: FleetTerminal; status: "available"; version: string }
  | { backend?: FleetTerminal; status: "unavailable"; reason: TerminalCheckFailure }
  | {
      backend: Extract<Declaration, { diagnosis: "context" }>["id"];
      status: "not_checked";
      reason: "automation_not_checked";
    }
);
