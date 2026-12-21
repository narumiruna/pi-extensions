import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { FleetLaunchDependencies } from "./fleet-controller.js";
import { assertGhosttyContext, GhosttyAdapter, GhosttyLaunchError } from "./ghostty.js";
import { HerdrAdapter, HerdrLaunchError } from "./herdr.js";
import { createPiLauncher } from "./launcher.js";
import { resolvePiInvocation } from "./pi-invocation.js";
import { RexAdapter, RexLaunchError } from "./rex.js";
import {
  type DetachedTerminalPort,
  type FleetTerminal,
  type FleetTerminalPort,
  type FleetTerminalPreference,
  resolveTerminalPreference,
  type TerminalCheckFailure,
  terminalCheckFailure,
} from "./terminal.js";
import { stripTmuxNextPrefix, TmuxAdapter, TmuxLaunchError } from "./tmux.js";
import { ZellijAdapter, ZellijLaunchError } from "./zellij.js";
import { ZmxAdapter, ZmxLaunchError } from "./zmx.js";

const TERMINAL_MAX_BUFFER = 16 * 1024;

export function defaultLaunchDependencies(pi: ExtensionAPI): FleetLaunchDependencies {
  return {
    createTmux: () => createDefaultTerminalPort(pi, "tmux"),
    createGhostty: () => createDefaultTerminalPort(pi, "ghostty"),
    createZellij: () => createDefaultTerminalPort(pi, "zellij"),
    createHerdr: () => createDefaultTerminalPort(pi, "herdr"),
    createRex: () => createDefaultTerminalPort(pi, "rex"),
    createZmx: () => createDefaultTerminalPort(pi, "zmx"),
    resolveInvocation: (args) => resolvePiInvocation(args),
    createLauncher: createPiLauncher,
  };
}

type TerminalPort = FleetTerminalPort | DetachedTerminalPort;

export function createDefaultTerminalPort(pi: ExtensionAPI, terminal: "zmx"): DetachedTerminalPort;
export function createDefaultTerminalPort(pi: ExtensionAPI, terminal: Exclude<FleetTerminal, "zmx">): FleetTerminalPort;
export function createDefaultTerminalPort(pi: ExtensionAPI, terminal: FleetTerminal): TerminalPort;
export function createDefaultTerminalPort(pi: ExtensionAPI, terminal: FleetTerminal): TerminalPort {
  const options = {
    execute: async (
      command: string,
      args: string[],
      execution: {
        signal?: AbortSignal;
        timeoutMs: number;
        cwd?: string;
      },
    ) =>
      pi.exec(command, args, {
        ...(execution.signal ? { signal: execution.signal } : {}),
        ...(execution.cwd ? { cwd: execution.cwd } : {}),
        timeout: execution.timeoutMs,
        maxBuffer: TERMINAL_MAX_BUFFER,
      }),
  };
  switch (terminal) {
    case "tmux":
      return new TmuxAdapter(options);
    case "ghostty":
      return new GhosttyAdapter(options);
    case "zellij":
      return new ZellijAdapter(options);
    case "herdr":
      return new HerdrAdapter(options);
    case "rex":
      return new RexAdapter(options);
    case "zmx":
      return new ZmxAdapter(options);
  }
}

export function createTerminalPort(launch: FleetLaunchDependencies, terminal: FleetTerminal): TerminalPort {
  switch (terminal) {
    case "tmux":
      return launch.createTmux();
    case "ghostty":
      return launch.createGhostty();
    case "zellij":
      return launch.createZellij();
    case "herdr":
      return launch.createHerdr();
    case "rex":
      return launch.createRex();
    case "zmx":
      return launch.createZmx();
  }
}

export type TerminalDiagnosis = { source: "auto" | "configured" | "override" } & (
  | { backend: FleetTerminal; status: "available"; version: string }
  | { backend?: FleetTerminal; status: "unavailable"; reason: TerminalCheckFailure }
  | { backend: "ghostty"; status: "not_checked"; reason: "automation_not_checked" }
);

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
    if (backend === "ghostty") {
      assertGhosttyContext(platform, environment.TERM_PROGRAM);
      return { source, backend, status: "not_checked", reason: "automation_not_checked" };
    }
    const version = await createPort(backend).assertAvailable(signal);
    signal.throwIfAborted();
    const normalized = backend === "tmux" ? stripTmuxNextPrefix(version) : version;
    const numeric = /^\d{1,10}\.\d{1,10}(?:\.\d{1,10})?(?=$|[a-z+-])/u.exec(normalized)?.[0];
    return numeric
      ? { source, backend, status: "available", version: numeric }
      : { source, backend, status: "unavailable", reason: "invalid_version" };
  } catch (error) {
    signal.throwIfAborted();
    return { source, ...(backend ? { backend } : {}), status: "unavailable", reason: terminalCheckFailure(error) };
  }
}

type TerminalLaunchError =
  GhosttyLaunchError | HerdrLaunchError | RexLaunchError | TmuxLaunchError | ZellijLaunchError | ZmxLaunchError;

export function isTerminalLaunchError(error: unknown): error is TerminalLaunchError {
  return (
    error instanceof GhosttyLaunchError ||
    error instanceof HerdrLaunchError ||
    error instanceof RexLaunchError ||
    error instanceof TmuxLaunchError ||
    error instanceof ZellijLaunchError ||
    error instanceof ZmxLaunchError
  );
}

export function createTerminalLaunchError(
  terminal: FleetTerminal,
  message: string,
  splitCreated: boolean,
  terminalId?: string,
): TerminalLaunchError {
  switch (terminal) {
    case "tmux":
      return new TmuxLaunchError(message, splitCreated, terminalId);
    case "ghostty":
      return new GhosttyLaunchError(message, splitCreated, terminalId);
    case "zellij":
      return new ZellijLaunchError(message, splitCreated, terminalId);
    case "herdr":
      return new HerdrLaunchError(message, splitCreated, terminalId);
    case "rex":
      return new RexLaunchError(message, splitCreated, terminalId);
    case "zmx":
      return new ZmxLaunchError(message, splitCreated, terminalId);
  }
}
