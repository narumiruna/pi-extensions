import fs from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { getAgentDir, withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { DEFAULT_ACTIVE_JOB_LIMIT, MAX_ACTIVE_JOB_LIMIT } from "./job-limits.js";

export interface SubagentSettings {
  showWidget: boolean;
  showJobId: boolean;
  showTools: boolean;
  showTiming: boolean;
  maxActiveJobs: number;
}

export const DEFAULT_SUBAGENT_SETTINGS: Readonly<SubagentSettings> = Object.freeze({
  showWidget: true,
  showJobId: false,
  showTools: false,
  showTiming: true,
  maxActiveJobs: DEFAULT_ACTIVE_JOB_LIMIT,
});

const SETTINGS_KEYS = Object.keys(DEFAULT_SUBAGENT_SETTINGS) as (keyof SubagentSettings)[];

type SettingsDocument = {
  document?: Record<string, unknown>;
  diagnostics: string[];
};

export function subagentSettingsPath(): string {
  return join(getAgentDir(), "pi-subagents.json");
}

/** User-only settings with in-process ordering; this does not lock other Pi processes. */
export class SubagentSettingsStore {
  private effective: SubagentSettings = { ...DEFAULT_SUBAGENT_SETTINGS };
  private executablePaths: unknown;
  private tail: Promise<void> = Promise.resolve();

  constructor(readonly userPath: string) {}

  get settings(): SubagentSettings {
    return { ...this.effective };
  }

  getPiExecutablePath(platform: NodeJS.Platform = process.platform): string | undefined {
    const paths = this.executablePaths;
    if (paths === undefined) return undefined;
    if (typeof paths !== "object" || paths === null || Array.isArray(paths)) {
      throw new Error("Invalid piExecutablePath in pi-subagents.json: expected an object keyed by platform.");
    }
    if (!Object.hasOwn(paths, platform)) return undefined;
    const value = (paths as Record<string, unknown>)[platform];
    if (
      typeof value !== "string" ||
      value.includes("\0") ||
      (platform === "win32"
        ? !win32.isAbsolute(value) || win32.parse(value).root.length <= 1
        : !posix.isAbsolute(value))
    ) {
      throw new Error(
        `Invalid piExecutablePath.${platform} in pi-subagents.json: expected an absolute executable path.`,
      );
    }
    return value;
  }

  load(): Promise<{ settings: SubagentSettings; diagnostics: string[] }> {
    return this.enqueue(async () => {
      const loaded = await readDocument(this.userPath);
      const settings = normalizeSettings(loaded.document ?? {}, loaded.diagnostics);
      this.effective = settings;
      this.executablePaths = loaded.document?.piExecutablePath;
      return { settings: this.settings, diagnostics: loaded.diagnostics };
    }).catch((error: unknown) => ({
      settings: this.settings,
      diagnostics: [readDiagnostic(this.userPath, error)],
    }));
  }

  save(
    key: keyof SubagentSettings,
    value: SubagentSettings[keyof SubagentSettings],
    signal: AbortSignal,
  ): Promise<SubagentSettings> {
    return this.enqueue(async () => {
      signal.throwIfAborted();
      if (
        !SETTINGS_KEYS.includes(key) ||
        (key === "maxActiveJobs" ? !isActiveJobLimit(value) : typeof value !== "boolean")
      ) {
        throw new Error("Invalid subagent settings update");
      }
      const loaded = await readDocument(this.userPath);
      signal.throwIfAborted();
      if (!loaded.document) {
        throw new Error(`Cannot save subagent settings: ${loaded.diagnostics.join("; ")}`);
      }
      // Read again for each save and patch only the requested key, including after a failed save.
      const document = { ...loaded.document, [key]: value };
      const settings = normalizeSettings(document, []);
      const parent = dirname(this.userPath);
      await fs.mkdir(parent, { recursive: true });
      signal.throwIfAborted();
      const temporary = await fs.mkdtemp(join(parent, ".pi-subagents-"));
      try {
        signal.throwIfAborted();
        const staged = join(temporary, "settings.json");
        await fs.writeFile(staged, `${JSON.stringify(document, null, 2)}\n`, { flag: "wx", signal });
        signal.throwIfAborted();
        await fs.rename(staged, this.userPath);
        // Rename is the commit point. Cancellation or cleanup must not turn a commit into a failure.
        this.effective = settings;
        this.executablePaths = document.piExecutablePath;
        return this.settings;
      } finally {
        await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
      }
    });
  }

  flush(): Promise<void> {
    return this.tail;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    // Register immediately so other stores and Pi file operations retain request order too.
    const result = withFileMutationQueue(this.userPath, async () => {
      await previous;
      return operation();
    });
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
}

async function readDocument(path: string): Promise<SettingsDocument> {
  let text: string;
  try {
    text = await fs.readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { document: {}, diagnostics: [] };
    }
    return { diagnostics: [readDiagnostic(path, error)] };
  }
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return { diagnostics: [`Cannot load subagent settings at ${path}: invalid JSON`] };
  }
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    return { diagnostics: [`Cannot load subagent settings at ${path}: expected a JSON object`] };
  }
  return { document: document as Record<string, unknown>, diagnostics: [] };
}

function normalizeSettings(document: Record<string, unknown>, diagnostics: string[]): SubagentSettings {
  const settings = { ...DEFAULT_SUBAGENT_SETTINGS };
  for (const key of SETTINGS_KEYS) {
    if (!Object.hasOwn(document, key)) continue;
    const value = document[key];
    if (key === "maxActiveJobs") {
      if (isActiveJobLimit(value)) settings.maxActiveJobs = value;
      else
        diagnostics.push(
          `Ignored invalid subagent setting ${key}: expected an integer from 1 to ${MAX_ACTIVE_JOB_LIMIT}`,
        );
    } else if (typeof value === "boolean") {
      settings[key] = value;
    } else {
      diagnostics.push(`Ignored invalid subagent setting ${key}: expected a boolean`);
    }
  }
  return settings;
}

function isActiveJobLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_ACTIVE_JOB_LIMIT;
}

function readDiagnostic(path: string, error: unknown): string {
  return `Cannot load subagent settings at ${path}: ${error instanceof Error ? error.message : String(error)}`;
}
