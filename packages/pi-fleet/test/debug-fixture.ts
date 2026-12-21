import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "vitest";
import { FLEET_LOG_FILENAME } from "../src/diagnostics/debug-log.js";
import { createFleetSettingsRuntime, FLEET_SETTINGS_FILE } from "../src/pi/settings.js";

export function fleetDebugFixture(context: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-fleet-debug-")));
  context.onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const logPath = join(root, FLEET_LOG_FILENAME);
  const settingsPath = join(root, FLEET_SETTINGS_FILE);
  const settings = createFleetSettingsRuntime({ path: settingsPath });
  return {
    root,
    logPath,
    settingsPath,
    settings,
    records: (): Record<string, unknown>[] =>
      existsSync(logPath)
        ? readFileSync(logPath, "utf8")
            .trimEnd()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        : [],
  };
}
