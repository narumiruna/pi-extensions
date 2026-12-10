import { quoteShell } from "./launcher.js";
import { type TerminalSplitDirection, terminalCheckError } from "./terminal.js";

export interface HerdrCommandResult {
  stdout: string;
  stderr: string;
  code: number;
  killed: boolean;
  truncated?: boolean;
}

export type HerdrCommandExecutor = (
  command: string,
  args: string[],
  options: { signal?: AbortSignal; timeoutMs: number },
) => Promise<HerdrCommandResult>;

export interface HerdrAdapterOptions {
  execute: HerdrCommandExecutor;
  herdrEnvironment?: string;
  herdrPaneId?: string;
  timeoutMs?: number;
}

export interface SpawnHerdrSplitOptions {
  direction: TerminalSplitDirection;
  cwd: string;
  launcherCommand: string;
  signal?: AbortSignal;
  isCurrent(): boolean;
}

export class HerdrLaunchError extends Error {
  constructor(
    message: string,
    readonly splitCreated = false,
    readonly terminalId?: string,
  ) {
    super(message);
    this.name = "HerdrLaunchError";
  }
}

const MINIMUM_HERDR_VERSION = { major: 0, minor: 9, patch: 5 } as const;
const HERDR_PANE_ID = /^w[0-9A-Za-z]{1,20}:p[0-9A-Za-z]{1,20}$/u;

export class HerdrAdapter {
  private readonly herdrEnvironment: string | undefined;
  private readonly herdrPaneId: string | undefined;
  private readonly timeoutMs: number;

  constructor(private readonly options: HerdrAdapterOptions) {
    this.herdrEnvironment = options.herdrEnvironment ?? process.env.HERDR_ENV;
    this.herdrPaneId = options.herdrPaneId ?? process.env.HERDR_PANE_ID;
    this.timeoutMs = options.timeoutMs ?? 5_000;
  }

  async assertAvailable(signal?: AbortSignal): Promise<string> {
    throwIfAborted(signal, "Herdr availability check aborted");
    if (this.herdrEnvironment !== "1") {
      throw terminalCheckError(
        new HerdrLaunchError("Pi Fleet must be running inside Herdr to create a split"),
        "invalid_terminal_context",
      );
    }
    if (!this.herdrPaneId || !HERDR_PANE_ID.test(this.herdrPaneId)) {
      throw terminalCheckError(
        new HerdrLaunchError("Pi Fleet could not identify the current Herdr pane"),
        "invalid_terminal_context",
      );
    }
    let result: HerdrCommandResult;
    try {
      result = await this.options.execute("herdr", ["--version"], {
        ...(signal ? { signal } : {}),
        timeoutMs: this.timeoutMs,
      });
    } catch {
      if (signal?.aborted) throwIfAborted(signal, "Herdr availability check aborted");
      throw terminalCheckError(
        new HerdrLaunchError("Pi Fleet could not run Herdr to check its version"),
        "command_failed",
      );
    }
    if (result.truncated)
      throw terminalCheckError(new HerdrLaunchError("Herdr version output exceeded the output limit"), "output_limit");
    throwIfAborted(signal, "Herdr availability check aborted");
    if (result.code !== 0 || result.killed) {
      throw terminalCheckError(new HerdrLaunchError("Pi Fleet could not query the Herdr version"), "command_failed");
    }
    const version = result.stdout.trim().replace(/^herdr\s+/u, "");
    const parsed = parseVersion(version);
    if (!parsed) throw terminalCheckError(new HerdrLaunchError("Herdr returned an invalid version"), "invalid_version");
    if (compareVersion(parsed, MINIMUM_HERDR_VERSION) < 0) {
      throw terminalCheckError(new HerdrLaunchError("Pi Fleet requires Herdr 0.9.5 or newer"), "version_too_old");
    }
    return version;
  }

  async spawnSplit(options: SpawnHerdrSplitOptions): Promise<{ terminalId: string; version: string }> {
    throwIfAborted(options.signal, "Herdr split creation aborted");
    validateSpawnOptions(options);
    const version = await this.assertAvailable(options.signal);
    if (!options.isCurrent()) {
      throw new HerdrLaunchError("Pi Fleet session became stale before Herdr split creation");
    }
    throwIfAborted(options.signal, "Herdr split creation aborted");
    const nativeDirection = options.direction === "down" || options.direction === "up" ? "down" : "right";
    let result: HerdrCommandResult;
    try {
      result = await this.options.execute(
        "herdr",
        ["pane", "split", "--current", "--direction", nativeDirection, "--cwd", options.cwd, "--no-focus"],
        {
          ...(options.signal ? { signal: options.signal } : {}),
          timeoutMs: this.timeoutMs,
        },
      );
    } catch {
      if (options.signal?.aborted) {
        throw new HerdrLaunchError(
          "Herdr split creation was cancelled after launch began; a partial split may remain open",
          true,
        );
      }
      throw new HerdrLaunchError("Herdr could not create the Pi Fleet split");
    }
    if (result.truncated) {
      throw new HerdrLaunchError("Herdr split output exceeded the output limit; a partial split may remain open", true);
    }
    const terminalId = readPaneId(result.stdout);
    if (options.signal?.aborted) {
      throw new HerdrLaunchError("Herdr created the split after Pi Fleet launch was cancelled", true, terminalId);
    }
    if (result.killed) {
      throw new HerdrLaunchError("Herdr split creation timed out; a partial split may remain open", true, terminalId);
    }
    if (result.code !== 0) {
      throw herdrCommandError(result, "split", false);
    }
    if (!terminalId) {
      throw new HerdrLaunchError("Herdr created a split but returned no pane identity", true);
    }
    if (!options.isCurrent()) {
      throw new HerdrLaunchError("Pi Fleet session became stale after Herdr created the split", true, terminalId);
    }
    if (options.direction === "left" || options.direction === "up") {
      await this.placePane(options.direction, terminalId, options.signal);
    }
    if (options.signal?.aborted) {
      throw new HerdrLaunchError("Herdr created the split after Pi Fleet launch was cancelled", true, terminalId);
    }
    if (!options.isCurrent()) {
      throw new HerdrLaunchError("Pi Fleet session became stale after Herdr created the split", true, terminalId);
    }
    let launch: HerdrCommandResult;
    try {
      launch = await this.options.execute("herdr", ["pane", "run", terminalId, quoteShell(options.launcherCommand)], {
        ...(options.signal ? { signal: options.signal } : {}),
        timeoutMs: this.timeoutMs,
      });
    } catch {
      if (options.signal?.aborted) {
        throw new HerdrLaunchError(
          "Herdr launcher submission was cancelled after the split existed; the partial pane remains open",
          true,
          terminalId,
        );
      }
      throw new HerdrLaunchError("Herdr could not submit the Pi Fleet launcher to the new pane", true, terminalId);
    }
    if (launch.truncated) {
      throw new HerdrLaunchError(
        "Herdr launcher submission exceeded the output limit; the partial pane remains open",
        true,
        terminalId,
      );
    }
    if (options.signal?.aborted) {
      throw new HerdrLaunchError(
        "Herdr launcher submission was cancelled after it began; the partial pane remains open",
        true,
        terminalId,
      );
    }
    if (launch.killed || launch.code !== 0) {
      throw herdrCommandError(launch, "launcher submission", true, terminalId);
    }
    if (!options.isCurrent()) {
      throw new HerdrLaunchError("Pi Fleet session became stale after Herdr submitted the launcher", true, terminalId);
    }
    return { terminalId, version };
  }

  private async placePane(direction: "left" | "up", terminalId: string, signal?: AbortSignal): Promise<void> {
    let result: HerdrCommandResult;
    try {
      result = await this.options.execute("herdr", ["pane", "swap", "--direction", direction, "--pane", terminalId], {
        ...(signal ? { signal } : {}),
        timeoutMs: this.timeoutMs,
      });
    } catch {
      if (signal?.aborted) throw placementCancellationError(terminalId);
      throw new HerdrLaunchError(
        `Herdr created the Pi Fleet split, but ${direction} placement failed`,
        true,
        terminalId,
      );
    }
    if (result.truncated) {
      throw new HerdrLaunchError(
        `Herdr created the Pi Fleet split, but ${direction} placement output exceeded the output limit`,
        true,
        terminalId,
      );
    }
    if (signal?.aborted) throw placementCancellationError(terminalId);
    if (result.killed || result.code !== 0) {
      throw new HerdrLaunchError(
        `Herdr created the Pi Fleet split, but ${direction} placement failed`,
        true,
        terminalId,
      );
    }
  }
}

function placementCancellationError(terminalId: string): HerdrLaunchError {
  return new HerdrLaunchError(
    "Herdr split placement was cancelled after creation; the partial split remains open",
    true,
    terminalId,
  );
}

function validateSpawnOptions(options: SpawnHerdrSplitOptions): void {
  if (
    options.direction !== "right" &&
    options.direction !== "down" &&
    options.direction !== "left" &&
    options.direction !== "up"
  ) {
    throw new HerdrLaunchError("Pi Fleet split direction is invalid");
  }
  if (!options.cwd || options.cwd.includes("\0") || Buffer.byteLength(options.cwd) > 4_096) {
    throw new HerdrLaunchError("Pi Fleet working directory is invalid");
  }
  const command = options.launcherCommand;
  if (!command || /\p{Cc}/u.test(command) || Buffer.byteLength(command) > 4_096) {
    throw new HerdrLaunchError("Pi Fleet launcher command is invalid");
  }
}

function readPaneId(stdout: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const result = (parsed as { result?: unknown }).result;
  if (typeof result !== "object" || result === null) return undefined;
  const pane = (result as { pane?: unknown }).pane;
  if (typeof pane !== "object" || pane === null) return undefined;
  const paneId = (pane as { pane_id?: unknown }).pane_id;
  return typeof paneId === "string" && HERDR_PANE_ID.test(paneId) ? paneId : undefined;
}

function herdrCommandError(
  result: HerdrCommandResult,
  stage: string,
  splitCreated: boolean,
  terminalId?: string,
): HerdrLaunchError {
  const detail = `${result.stderr}\n${result.stdout}`;
  if (result.code === 2) {
    return new HerdrLaunchError(
      `Herdr rejected the Pi Fleet ${stage} arguments; Pi Fleet requires Herdr 0.9.5 or newer`,
      splitCreated,
      terminalId,
    );
  }
  if (/no (?:running )?server|not running|connect|socket|no session/iu.test(detail)) {
    return new HerdrLaunchError(`Herdr has no running session for the Pi Fleet ${stage}`, splitCreated, terminalId);
  }
  if (/pane|tab|workspace/iu.test(detail)) {
    return new HerdrLaunchError(
      `Herdr reported an unavailable pane for the Pi Fleet ${stage}`,
      splitCreated,
      terminalId,
    );
  }
  return new HerdrLaunchError(`Herdr could not complete the Pi Fleet ${stage}`, splitCreated, terminalId);
}

function parseVersion(value: string): { major: number; minor: number; patch: number } | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/u.exec(value);
  if (!match) return undefined;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function compareVersion(
  left: { major: number; minor: number; patch: number },
  right: { major: number; minor: number; patch: number },
): number {
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch;
}

function throwIfAborted(signal: AbortSignal | undefined, message: string): void {
  if (!signal?.aborted) return;
  const error = new Error(message);
  error.name = "AbortError";
  throw error;
}
