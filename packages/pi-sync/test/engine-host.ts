import { getAgentDir, withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { configureEngineHost, type EngineHost, engineHost } from "../src/engine/host.js";
import { localInteractions } from "../src/runtime/local-host.js";

/** Scope an explicitly injected engine-unit action; never used by the production client. */
export async function withEngineFixtureHost<T>(
  action: () => Promise<T>,
  overrides: Partial<EngineHost> = {},
): Promise<T> {
  const previous = engineHost();
  installEngineFixtureHost(overrides);
  try {
    return await action();
  } finally {
    configureEngineHost(previous);
  }
}

/** Explicit in-process host for engine unit fixtures only. Never a production fallback. */
export function installEngineFixtureHost(overrides: Partial<EngineHost> = {}) {
  configureEngineHost({
    root: getAgentDir,
    hasOtherProcess: async () => false,
    mutate: (target, action) => withFileMutationQueue(target, action),
    ...localInteractions,
    ...overrides,
  });
}
