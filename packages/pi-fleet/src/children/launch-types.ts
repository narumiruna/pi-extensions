import type {
  FleetTerminal,
  FleetTerminalPreference,
  TerminalDiagnosis,
  TerminalPort,
  TerminalSplitDirection,
} from "../terminals/registry.js";

export interface PiInvocation {
  command: string;
  args: string[];
  environment?: { PI_CODING_AGENT_DIR: string };
}

export interface PiLauncher {
  path: string;
  command: string;
  cleanup(): Promise<void>;
}

export interface FleetLaunchDependencies {
  createTerminal(terminal: FleetTerminal): TerminalPort;
  resolveInvocation(args: string[]): PiInvocation;
  createLauncher(
    invocation: PiInvocation,
    directory: string,
    embeddedEnvironment?: Readonly<Record<string, string>>,
    cwd?: string,
  ): Promise<PiLauncher>;
}

export interface LaunchRuntime extends FleetLaunchDependencies {
  diagnose(
    preference: FleetTerminalPreference,
    terminal: FleetTerminal | undefined,
    signal: AbortSignal,
  ): Promise<TerminalDiagnosis>;
  createTerminalLaunchError(terminal: FleetTerminal, message: string, partial: boolean, terminalId?: string): Error;
}

export interface LaunchServices {
  settings(): Promise<{
    defaultTerminal: FleetTerminalPreference;
    confirmSessionLaunch: boolean;
    launchTimeoutMs: number;
  }>;
  resolveCwd(base: string, value?: string): Promise<string>;
  newShutdownKey(): Buffer;
  loadRuntime(): Promise<LaunchRuntime>;
}

export interface SpawnSessionInput {
  terminal?: FleetTerminal;
  direction?: TerminalSplitDirection;
  task?: string;
  name?: string;
  cwd?: string;
}

export interface SpawnSessionResult {
  sessionId: string;
  name?: string;
  cwd: string;
  terminal: FleetTerminal;
  terminalId: string;
  terminalVersion: string;
  ghosttyVersion?: string;
  kickoffAccepted: boolean;
}
