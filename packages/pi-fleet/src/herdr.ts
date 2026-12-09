import type { TerminalSplitDirection } from "./terminal.js";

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
  environment: Readonly<Record<string, string>>;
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
      throw new HerdrLaunchError("Pi Fleet must be running inside Herdr to create a split");
    }
    if (!this.herdrPaneId || !HERDR_PANE_ID.test(this.herdrPaneId)) {
      throw new HerdrLaunchError("Pi Fleet could not identify the current Herdr pane");
    }
    let result: HerdrCommandResult;
    try {
      result = await this.options.execute("herdr", ["--version"], {
        ...(signal ? { signal } : {}),
        timeoutMs: this.timeoutMs,
      });
    } catch {
      if (signal?.aborted) throwIfAborted(signal, "Herdr availability check aborted");
      throw new HerdrLaunchError("Pi Fleet could not run Herdr to check its version");
    }
    if (result.truncated) throw new HerdrLaunchError("Herdr version output exceeded the output limit");
    throwIfAborted(signal, "Herdr availability check aborted");
    if (result.code !== 0 || result.killed) {
      throw new HerdrLaunchError("Pi Fleet could not query the Herdr version");
    }
    const version = result.stdout.trim().replace(/^herdr\s+/u, "");
    const parsed = parseVersion(version);
    if (!parsed) throw new HerdrLaunchError("Herdr returned an invalid version");
    if (compareVersion(parsed, MINIMUM_HERDR_VERSION) < 0) {
      throw new HerdrLaunchError("Pi Fleet requires Herdr 0.9.5 or newer for pane splits with launch environments");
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
    // Herdr splits only to the right and down; left and up are reached by swapping the new pane with its neighbour.
    const nativeDirection = options.direction === "down" || options.direction === "up" ? "down" : "right";
    const environmentArgs = Object.entries(options.environment)
      .sort(([left], [right]) => left.localeCompare(right))
      .flatMap(([key, value]) => ["--env", `${key}=${value}`]);
    let result: HerdrCommandResult;
    try {
      result = await this.options.execute(
        "herdr",
        [
          "pane",
          "split",
          "--current",
          "--direction",
          nativeDirection,
          "--cwd",
          options.cwd,
          ...environmentArgs,
          "--no-focus",
        ],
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
      launch = await this.options.execute("herdr", ["pane", "run", terminalId, options.launcherCommand], {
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
  for (const [label, value, maxBytes] of [
    ["working directory", options.cwd, 4_096],
    ["launcher command", options.launcherCommand, 4_096],
  ] as const) {
    if (!value || value.includes("\0") || Buffer.byteLength(value) > maxBytes) {
      throw new HerdrLaunchError(`Pi Fleet ${label} is invalid`);
    }
  }
  let environmentBytes = 0;
  for (const [key, value] of Object.entries(options.environment)) {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/u.test(key) || value.includes("\0")) {
      throw new HerdrLaunchError("Pi Fleet launch environment is invalid");
    }
    environmentBytes += Buffer.byteLength(key) + Buffer.byteLength(value) + 1;
  }
  if (environmentBytes > 24 * 1024) {
    throw new HerdrLaunchError("Pi Fleet launch environment is too large");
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
