import { randomBytes } from "node:crypto";
import { isAbsolute } from "node:path";
import {
  type DetachedTerminalPort,
  TerminalLaunchError,
  terminalCheckError,
  ZMX_PREFIX,
  zmxAttachCommand,
} from "../terminal.js";

interface ZmxAdapterOptions {
  execute(
    command: string,
    args: string[],
    options: { signal?: AbortSignal; timeoutMs: number; cwd?: string },
  ): Promise<{ stdout: string; code: number; killed: boolean; truncated?: boolean }>;
  environment?: Readonly<NodeJS.ProcessEnv>;
}

export class ZmxLaunchError extends TerminalLaunchError {
  constructor(message: string, splitCreated = false, terminalId?: string) {
    super(
      splitCreated && terminalId
        ? `${message} Check zmx list --short before retrying. Only if listed, run: ${zmxAttachCommand(terminalId)}`
        : message,
      splitCreated,
      terminalId,
    );
    this.name = "ZmxLaunchError";
  }
}

export class ZmxAdapter implements DetachedTerminalPort {
  private target?: { version: string; prefix: string };

  constructor(private readonly options: ZmxAdapterOptions) {}

  async assertAvailable(signal?: AbortSignal): Promise<string> {
    this.target = undefined;
    this.target = await this.resolveTarget(signal);
    return this.target.version;
  }

  private async resolveTarget(signal?: AbortSignal) {
    const env = this.options.environment ?? process.env;
    const directory = env.ZMX_DIR || env.XDG_RUNTIME_DIR || env.TMPDIR;
    if (directory && !isAbsolute(directory)) {
      throw terminalCheckError(
        new ZmxLaunchError("zmx requires an absolute socket directory"),
        "invalid_terminal_context",
      );
    }
    const prefix = env.ZMX_SESSION_PREFIX ?? "";
    if (!ZMX_PREFIX.test(prefix)) {
      throw terminalCheckError(new ZmxLaunchError("Unsupported ZMX_SESSION_PREFIX"), "invalid_terminal_context");
    }
    const output = await this.query(["version"], signal);
    const version = /^zmx[ \t]+(\d{1,10}\.\d{1,10}\.\d{1,10})[ \t]*\r?$/mu.exec(output)?.[1];
    if (!version) throw terminalCheckError(new ZmxLaunchError("Invalid zmx version"), "invalid_version");
    const [major, minor, patch] = version.split(".").map(Number);
    if (major < 1 || (major === 1 && minor === 0 && patch < 2)) {
      throw terminalCheckError(new ZmxLaunchError("Pi Fleet requires zmx 1.0.2 or newer"), "version_too_old");
    }
    return { version, prefix };
  }

  async spawnDetached(options: Parameters<DetachedTerminalPort["spawnDetached"]>[0]) {
    const { cwd, launcherCommand, signal } = options;
    signal?.throwIfAborted();
    if (
      !isAbsolute(cwd) ||
      !isAbsolute(launcherCommand) ||
      /\p{Cc}/u.test(launcherCommand) ||
      Object.keys(options.environment).length
    ) {
      throw new ZmxLaunchError("zmx requires an absolute cwd and a private launcher with embedded launch variables");
    }
    const { version, prefix } = this.target ?? (await this.resolveTarget(signal));
    this.target = undefined;
    const terminalId = `${prefix}pifleet-${randomBytes(12).toString("hex")}`;
    const names = await this.query(["list", "--short"], signal, cwd);
    if (names && !names.endsWith("\n")) throw new ZmxLaunchError("Incomplete zmx session list");
    if (names.split(/\r?\n/u).includes(terminalId)) throw new ZmxLaunchError("zmx session name is already in use");
    if (!options.isCurrent()) throw new ZmxLaunchError("Pi Fleet session became stale before zmx launch");
    signal?.throwIfAborted();
    const result = await this.run(["run", terminalId, "-d", launcherCommand], signal, cwd).catch(() => undefined);
    if (signal?.aborted || !options.isCurrent()) {
      throw new ZmxLaunchError("zmx launch was interrupted.", true, terminalId);
    }
    if (!result || result.truncated || result.killed || result.code !== 0) {
      throw new ZmxLaunchError("Could not confirm zmx session creation.", true, terminalId);
    }
    return { terminalId, version };
  }

  private async query(args: string[], signal?: AbortSignal, cwd?: string): Promise<string> {
    signal?.throwIfAborted();
    const result = await this.run(args, signal, cwd).catch(() => undefined);
    signal?.throwIfAborted();
    if (result?.truncated)
      throw terminalCheckError(new ZmxLaunchError("zmx exceeded the output limit"), "output_limit");
    if (!result || result.killed || result.code !== 0) {
      throw terminalCheckError(new ZmxLaunchError(`Could not run zmx ${args[0]}`), "command_failed");
    }
    return result.stdout;
  }

  private async run(args: string[], signal?: AbortSignal, cwd?: string) {
    return this.options.execute("env", ["-u", "ZMX_SESSION_PREFIX", "-u", "ZMX_SESSION", "zmx", ...args], {
      timeoutMs: 5_000,
      signal,
      cwd,
    });
  }
}
