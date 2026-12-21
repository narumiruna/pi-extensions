import type { ExecResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { FleetLaunchDependencies } from "../children/launch-types.js";
import { createPiLauncher } from "../children/launcher.js";
import { resolvePiInvocation } from "../children/pi-invocation.js";
import { assertGhosttyContext, GhosttyAdapter, GhosttyLaunchError } from "./ghostty.js";
import { HerdrAdapter, HerdrLaunchError } from "./herdr.js";
import {
  type FleetTerminal,
  type FleetTerminalPreference,
  resolveTerminalPreference,
  type TerminalDiagnosis,
  type TerminalLaunchError,
  type TerminalPort,
  type TerminalPortFor,
  terminalCheckFailure,
  terminalDefinition,
} from "./registry.js";
import { RexAdapter, RexLaunchError } from "./rex.js";
import { TmuxAdapter, TmuxLaunchError } from "./tmux.js";
import { ZellijAdapter, ZellijLaunchError } from "./zellij.js";
import { ZmxAdapter, ZmxLaunchError } from "./zmx.js";

export type { TerminalDiagnosis } from "./registry.js";

const TERMINAL_MAX_BUFFER = 16 * 1024;

interface TerminalAdapterOptions {
  execute(
    command: string,
    args: string[],
    execution: { signal?: AbortSignal; timeoutMs: number; cwd?: string },
  ): Promise<ExecResult>;
}

interface TerminalFactory<Id extends FleetTerminal> {
  Adapter: new (options: TerminalAdapterOptions) => TerminalPortFor<Id>;
  LaunchError: new (message: string, splitCreated: boolean, terminalId?: string) => TerminalLaunchError;
  assertContext?: (platform: NodeJS.Platform, environment: Readonly<NodeJS.ProcessEnv>) => void;
}

const TERMINAL_FACTORIES = {
  tmux: { Adapter: TmuxAdapter, LaunchError: TmuxLaunchError },
  ghostty: {
    Adapter: GhosttyAdapter,
    LaunchError: GhosttyLaunchError,
    assertContext: (platform, environment) => assertGhosttyContext(platform, environment.TERM_PROGRAM),
  },
  zellij: { Adapter: ZellijAdapter, LaunchError: ZellijLaunchError },
  herdr: { Adapter: HerdrAdapter, LaunchError: HerdrLaunchError },
  rex: { Adapter: RexAdapter, LaunchError: RexLaunchError },
  zmx: { Adapter: ZmxAdapter, LaunchError: ZmxLaunchError },
} satisfies { [Id in FleetTerminal]: TerminalFactory<Id> };

export function defaultLaunchDependencies(pi: ExtensionAPI): FleetLaunchDependencies {
  return {
    createTerminal: (terminal) => createDefaultTerminalPort(pi, terminal),
    resolveInvocation: (args) => resolvePiInvocation(args),
    createLauncher: createPiLauncher,
  };
}

export function createDefaultTerminalPort<Id extends FleetTerminal>(
  pi: ExtensionAPI,
  terminal: Id,
): TerminalPortFor<Id>;
export function createDefaultTerminalPort(pi: ExtensionAPI, terminal: FleetTerminal): TerminalPort {
  const { Adapter } = TERMINAL_FACTORIES[terminal];
  const options: TerminalAdapterOptions = {
    execute: async (command, args, { signal, cwd, timeoutMs }) =>
      pi.exec(command, args, {
        ...(signal ? { signal } : {}),
        ...(cwd ? { cwd } : {}),
        timeout: timeoutMs,
        maxBuffer: TERMINAL_MAX_BUFFER,
      }),
  };
  return new Adapter(options);
}

export async function diagnoseTerminal(
  createPort: (terminal: FleetTerminal) => TerminalPort,
  preference: FleetTerminalPreference,
  override: FleetTerminal | undefined,
  environment: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform,
  signal: AbortSignal,
): Promise<TerminalDiagnosis> {
  const source = override ? "override" : preference === "auto" ? "auto" : "configured";
  let backend: FleetTerminal | undefined;
  try {
    signal.throwIfAborted();
    backend = resolveTerminalPreference(override ?? preference, environment);
    const definition = terminalDefinition(backend);
    if (definition.diagnosis === "context") {
      TERMINAL_FACTORIES[definition.id].assertContext(platform, environment);
      return { source, backend: definition.id, status: "not_checked", reason: "automation_not_checked" };
    }
    const version = await createPort(backend).assertAvailable(signal);
    signal.throwIfAborted();
    const normalized = definition.normalizeVersion?.(version) ?? version;
    const numeric = /^\d{1,10}\.\d{1,10}(?:\.\d{1,10})?(?=$|[a-z+-])/u.exec(normalized)?.[0];
    return numeric
      ? { source, backend, status: "available", version: numeric }
      : { source, backend, status: "unavailable", reason: "invalid_version" };
  } catch (error) {
    signal.throwIfAborted();
    return { source, ...(backend ? { backend } : {}), status: "unavailable", reason: terminalCheckFailure(error) };
  }
}

export { isTerminalLaunchError } from "./registry.js";

export function createTerminalLaunchError(
  terminal: FleetTerminal,
  message: string,
  splitCreated: boolean,
  terminalId?: string,
): TerminalLaunchError {
  const { LaunchError } = TERMINAL_FACTORIES[terminal];
  return new LaunchError(message, splitCreated, terminalId);
}
