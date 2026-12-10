import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { FleetLaunchDependencies } from "./fleet-controller.js";
import { GhosttyAdapter, GhosttyLaunchError } from "./ghostty.js";
import { HerdrAdapter, HerdrLaunchError } from "./herdr.js";
import { createPiLauncher } from "./launcher.js";
import { resolvePiInvocation } from "./pi-invocation.js";
import { RexAdapter, RexLaunchError } from "./rex.js";
import type { FleetTerminal, FleetTerminalPort } from "./terminal.js";
import { TmuxAdapter, TmuxLaunchError } from "./tmux.js";
import { ZellijAdapter, ZellijLaunchError } from "./zellij.js";

const TERMINAL_MAX_BUFFER = 16 * 1024;

export function defaultLaunchDependencies(pi: ExtensionAPI): FleetLaunchDependencies {
  return {
    createTmux: () => createDefaultTerminalPort(pi, "tmux"),
    createGhostty: () => createDefaultTerminalPort(pi, "ghostty"),
    createZellij: () => createDefaultTerminalPort(pi, "zellij"),
    createHerdr: () => createDefaultTerminalPort(pi, "herdr"),
    createRex: () => createDefaultTerminalPort(pi, "rex"),
    resolveInvocation: (args) => resolvePiInvocation(args),
    createLauncher: createPiLauncher,
  };
}

export function createDefaultTerminalPort(pi: ExtensionAPI, terminal: FleetTerminal): FleetTerminalPort {
  const options = {
    execute: async (
      command: string,
      args: string[],
      execution: {
        signal?: AbortSignal;
        timeoutMs: number;
      },
    ) =>
      pi.exec(command, args, {
        ...(execution.signal ? { signal: execution.signal } : {}),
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
  }
}

type TerminalLaunchError = GhosttyLaunchError | HerdrLaunchError | RexLaunchError | TmuxLaunchError | ZellijLaunchError;

export function isTerminalLaunchError(error: unknown): error is TerminalLaunchError {
  return (
    error instanceof GhosttyLaunchError ||
    error instanceof HerdrLaunchError ||
    error instanceof RexLaunchError ||
    error instanceof TmuxLaunchError ||
    error instanceof ZellijLaunchError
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
  }
}
