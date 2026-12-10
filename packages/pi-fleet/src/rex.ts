import { isAbsolute, join } from "node:path";
import { type FleetTerminalPort, REX_BLOCK_ID, type TerminalSplitDirection, terminalCheckError } from "./terminal.js";

interface RexCommandResult {
  stdout: string;
  code: number;
  killed: boolean;
  truncated?: boolean;
}

interface RexAdapterOptions {
  execute(
    command: string,
    args: string[],
    options: { signal?: AbortSignal; timeoutMs: number },
  ): Promise<RexCommandResult>;
  environment?: Readonly<NodeJS.ProcessEnv>;
  platform?: NodeJS.Platform;
  uid?: number;
}

interface RexTarget {
  binary: string;
  endpoint: string;
  sessionId: string;
  blockId: string;
  version: string;
}

export class RexLaunchError extends Error {
  constructor(
    message: string,
    readonly splitCreated = false,
    readonly terminalId?: string,
  ) {
    super(message);
    this.name = "RexLaunchError";
  }
}

const SESSION_ID = /^session:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const PROCESS_TIMEOUT_MS = 5_000;
const REX_OPTIONS = ["--autostart=false", "--timeout=3s"];
const DIRECTIONS: Record<TerminalSplitDirection, string> = {
  right: "right",
  down: "below",
  left: "left",
  up: "above",
};

export class RexAdapter implements FleetTerminalPort {
  private pendingTarget: RexTarget | undefined;

  constructor(private readonly options: RexAdapterOptions) {}

  async assertAvailable(signal?: AbortSignal): Promise<string> {
    this.pendingTarget = undefined;
    this.pendingTarget = await this.resolveTarget(signal);
    return this.pendingTarget.version;
  }

  async spawnSplit(options: Parameters<FleetTerminalPort["spawnSplit"]>[0]): Promise<{
    terminalId: string;
    version: string;
  }> {
    throwIfAborted(options.signal);
    if (!Object.hasOwn(DIRECTIONS, options.direction)) throw new RexLaunchError("Pi Fleet split direction is invalid");
    if (!isAbsolutePath(options.cwd)) throw new RexLaunchError("Pi Fleet working directory is invalid");
    if (!isAbsolutePath(options.launcherCommand) || Object.keys(options.environment).length !== 0) {
      throw new RexLaunchError("Pi Fleet requires a private launcher with embedded launch variables for Rex");
    }
    const target = this.pendingTarget ?? (await this.resolveTarget(options.signal));
    this.pendingTarget = undefined;
    if (!options.isCurrent()) throw new RexLaunchError("Pi Fleet session became stale before Rex split creation");
    throwIfAborted(options.signal);
    let result: RexCommandResult;
    try {
      result = await this.run(
        target.binary,
        [
          "--server",
          target.endpoint,
          "split",
          "--session",
          target.sessionId,
          "--block",
          target.blockId,
          `--split=${DIRECTIONS[options.direction]}`,
          "--cwd",
          options.cwd,
          "--focus=false",
          "--keep-open",
          "--json",
          "--shell=none",
          "--",
          options.launcherCommand,
        ],
        options.signal,
      );
    } catch (error) {
      if (!options.signal?.aborted && isRecord(error) && (error.code === "ENOENT" || error.code === "EACCES")) {
        throw rexBinaryError();
      }
      throw partialSplit(options.signal?.aborted ? "was cancelled" : "could not be confirmed");
    }
    if (result.truncated) throw partialSplit("output exceeded the output limit");
    const terminalId = readChildBlock(result.stdout, target.blockId);
    if (options.signal?.aborted) throw partialSplit("was cancelled", terminalId);
    if (result.killed) throw partialSplit("timed out", terminalId);
    if (result.code === 2 && !terminalId) throw new RexLaunchError("Rex rejected the Pi Fleet split arguments");
    if (result.code === 3 && !terminalId) throw new RexLaunchError("Rex split target pane or session is unavailable");
    if (result.code !== 0) throw partialSplit("could not be confirmed", terminalId);
    if (!terminalId) throw partialSplit("returned no valid child pane identity");
    if (!options.isCurrent()) throw partialSplit("finished after the Pi Fleet session became stale", terminalId);
    return { terminalId, version: target.version };
  }

  private async resolveTarget(signal?: AbortSignal): Promise<RexTarget> {
    throwIfAborted(signal);
    const platform = this.options.platform ?? process.platform;
    const uid = this.options.uid ?? process.getuid?.();
    if ((platform !== "darwin" && platform !== "linux") || uid === undefined) {
      throw terminalCheckError(
        new RexLaunchError("Pi Fleet supports Rex on macOS and Linux only"),
        "unsupported_platform",
      );
    }
    const { REX_BLOCK: blockId, REX_BIN_DIR: binDir, REX_SERVER: server } = this.options.environment ?? process.env;
    if (!blockId || !REX_BLOCK_ID.test(blockId)) {
      throw terminalCheckError(
        new RexLaunchError("Pi Fleet must be running inside a Rex pane with a valid REX_BLOCK"),
        "invalid_terminal_context",
      );
    }
    if (!isAbsolutePath(binDir)) throw terminalCheckError(rexBinaryError(), "invalid_terminal_context");
    if (server && !isUnixEndpoint(server))
      throw terminalCheckError(
        new RexLaunchError("Pi Fleet requires a local Rex Unix socket"),
        "invalid_terminal_context",
      );
    const binary = join(binDir, "rex");
    validateVersion((await this.probe(binary, ["version", "--json"], "version", signal)).rex_version);
    const identity = await this.probe(
      binary,
      [...(server ? ["--server", server] : []), "whoami", "--json"],
      "identity",
      signal,
    );
    const version = validateVersion(identity.rex_version);
    const { endpoint, principal, session_id: sessionId, block_id: actualBlock } = identity;
    if (!isUnixEndpoint(endpoint) || !isRecord(principal) || principal.transport !== "unix" || principal.uid !== uid) {
      throw terminalCheckError(
        new RexLaunchError("Pi Fleet requires a local Rex Unix socket for the current user"),
        "invalid_terminal_context",
      );
    }
    if (actualBlock !== blockId || typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) {
      throw terminalCheckError(
        new RexLaunchError("Rex could not confirm the current Pi Fleet pane and session"),
        "invalid_terminal_context",
      );
    }
    return { binary, endpoint, sessionId, blockId, version };
  }

  private async probe(
    binary: string,
    args: string[],
    label: "version" | "identity",
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    throwIfAborted(signal);
    let result: RexCommandResult;
    try {
      result = await this.run(binary, args, signal);
    } catch {
      throwIfAborted(signal);
      throw terminalCheckError(rexBinaryError(), "command_failed");
    }
    if (result.truncated)
      throw terminalCheckError(new RexLaunchError(`Rex ${label} output exceeded the output limit`), "output_limit");
    throwIfAborted(signal);
    if (result.killed || result.code !== 0)
      throw terminalCheckError(new RexLaunchError(`Pi Fleet could not query the Rex ${label}`), "command_failed");
    const value = readObject(result.stdout);
    if (!value)
      throw terminalCheckError(
        new RexLaunchError(`Rex returned invalid ${label} JSON`),
        label === "version" ? "invalid_version" : "invalid_terminal_context",
      );
    return value;
  }

  private run(binary: string, args: string[], signal?: AbortSignal): Promise<RexCommandResult> {
    return this.options.execute(binary, [...REX_OPTIONS, ...args], {
      ...(signal ? { signal } : {}),
      timeoutMs: PROCESS_TIMEOUT_MS,
    });
  }
}

function readChildBlock(stdout: string, parent: string): string | undefined {
  const response = readObject(stdout);
  if (response?.anchor_id !== parent || !Array.isArray(response.block_ids) || response.block_ids.length !== 1) {
    return undefined;
  }
  const [child] = response.block_ids;
  return typeof child === "string" && child !== parent && REX_BLOCK_ID.test(child) ? child : undefined;
}

function readObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbsolutePath(value: unknown): value is string {
  return typeof value === "string" && Buffer.byteLength(value) <= 4_096 && !/\p{Cc}/u.test(value) && isAbsolute(value);
}

function isUnixEndpoint(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("unix:///") && isAbsolutePath(value.slice("unix://".length));
}

function validateVersion(value: unknown): string {
  const version = typeof value === "string" && value.length <= 128 ? value : "";
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z.-]+)?$/u.exec(version);
  if (!match || Number(match[1]) < 1 || (match[1] === "1" && match[2] === "0" && match[3] === "0")) {
    throw terminalCheckError(
      new RexLaunchError("Pi Fleet requires Rex stable 1.0.1 or newer"),
      match ? "version_too_old" : "invalid_version",
    );
  }
  return version;
}

function partialSplit(reason: string, terminalId?: string): RexLaunchError {
  return new RexLaunchError(`Rex split ${reason}; a partial pane may remain open`, true, terminalId);
}

function rexBinaryError(): RexLaunchError {
  return new RexLaunchError("Pi Fleet could not run the official Rex CLI at REX_BIN_DIR/rex; start Pi inside Rex");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error("Rex launch aborted");
    error.name = "AbortError";
    throw error;
  }
}
