import { randomBytes } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { LaunchOperation } from "../children/launch.js";
import type { FleetLaunchDependencies, LaunchServices } from "../children/launch-types.js";
import { GroupMembership } from "../groups/membership.js";
import { MessagingService } from "../messages/delivery.js";
import { FleetTransport } from "../peers/transport.js";
import type { SessionDependencies } from "../sessions/dependencies.js";
import { abortError, SessionScope, throwIfAborted } from "../sessions/session-scope.js";
import type { FleetHost } from "./host-types.js";
import type { FleetSettingsRuntime } from "./settings.js";

export interface FleetControllerDependencies extends SessionDependencies, FleetLaunchDependencies {}

export function defaultSessionDependencies(): SessionDependencies {
  return {
    createTransport: (options) => new FleetTransport(options),
    realpath,
    isDirectory: async (value) => (await stat(value)).isDirectory(),
    now: Date.now,
    randomId: (prefix) => `${prefix}_${randomBytes(16).toString("hex")}`,
    sleep: abortableSleep,
    environment: process.env,
  };
}

export function createSession(host: FleetHost, deps: SessionDependencies, services: LaunchServices) {
  const scope = new SessionScope(host);
  const messages = new MessagingService(scope, deps);
  const groups = new GroupMembership(scope, deps, messages);
  const launch = new LaunchOperation(scope, groups, messages, deps, services);
  return { scope, messages, groups, launch, close: () => scope.close(() => groups.leave()) };
}

export function launchServices(
  pi: ExtensionAPI,
  settings: FleetSettingsRuntime,
  deps: SessionDependencies,
  injected?: FleetLaunchDependencies,
): LaunchServices {
  return {
    async settings() {
      await settings.flush();
      return settings.get().settings;
    },
    newShutdownKey: () => randomBytes(32),
    async loadRuntime() {
      const runtime = await import("../terminals/factory.js");
      const launch = injected ?? runtime.defaultLaunchDependencies(pi);
      return {
        createTerminal: (terminal) => launch.createTerminal(terminal),
        diagnose: (preference, terminal, signal) =>
          runtime.diagnoseTerminal(
            (id) => launch.createTerminal(id),
            preference,
            terminal,
            deps.environment,
            process.platform,
            signal,
          ),
        resolveInvocation: (args) => launch.resolveInvocation(args),
        createLauncher: (...args) => launch.createLauncher(...args),
        createTerminalLaunchError: runtime.createTerminalLaunchError,
      };
    },
    async resolveCwd(base, value) {
      const requested = value?.trim() ? resolve(base, value) : base;
      const canonical = await deps.realpath(requested);
      if (canonical.includes("\0") || Buffer.byteLength(canonical) > 4_096) {
        throw new Error("Pi Fleet child cwd is invalid or too large");
      }
      if (!(await deps.isDirectory(canonical))) {
        throw new Error("Pi Fleet child cwd must be an existing directory");
      }
      return canonical;
    },
  };
}

async function abortableSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal, "Pi Fleet wait aborted");
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error) rejectPromise(error);
      else resolvePromise();
    };
    const timer = setTimeout(() => finish(), milliseconds);
    const abort = () => finish(abortError("Pi Fleet wait aborted"));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
