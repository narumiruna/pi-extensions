import { normalizeDirectoryRules } from "../policy/directory.js";
import { normalizeSyncExclude, sameSyncExclude } from "../policy/exclude.js";
import { compareSyncInclude, normalizeSyncInclude } from "../policy/include.js";
import type { DirectoryScope } from "../snapshot/snapshot-types.js";

export interface RemoteSelectionDecision {
  setupName: string;
  configIdentity: string;
  localInclude: readonly string[];
  remoteInclude: readonly string[];
  localExclude?: readonly string[];
  remoteExclude?: readonly string[];
  localDirectory?: DirectoryScope;
  remoteDirectory?: DirectoryScope;
}

export class RemoteSelectionMismatchError extends Error {
  readonly decision: RemoteSelectionDecision;
  readonly setupName: string;
  readonly localInclude: string[];
  readonly remoteInclude: string[];

  constructor(
    setupName: string,
    localInclude: unknown,
    remoteInclude: unknown,
    configIdentity = JSON.stringify([setupName, normalizeSyncInclude(localInclude)]),
    localExclude?: string[],
    remoteExclude?: string[],
    localDirectory?: DirectoryScope,
    remoteDirectory?: DirectoryScope,
  ) {
    const local = normalizeSyncInclude(localInclude);
    const remote = normalizeSyncInclude(remoteInclude, "transfer");
    super(
      formatRemoteSelectionMismatch(
        setupName,
        local,
        remote,
        localExclude,
        remoteExclude,
        localDirectory,
        remoteDirectory,
      ),
    );
    this.name = "RemoteSelectionMismatchError";
    this.setupName = setupName;
    this.localInclude = local;
    this.remoteInclude = remote;
    this.decision = {
      setupName,
      configIdentity,
      localInclude: [...local],
      remoteInclude: [...remote],
      ...(localExclude === undefined ? {} : { localExclude: normalizeSyncExclude(localExclude) }),
      ...(remoteExclude === undefined ? {} : { remoteExclude: normalizeSyncExclude(remoteExclude) }),
      ...(localDirectory?.scope ? { localDirectory: directoryRules(localDirectory) } : {}),
      ...(remoteDirectory?.scope ? { remoteDirectory: directoryRules(remoteDirectory) } : {}),
    };
  }
}

function directoryRules(directory: DirectoryScope): DirectoryScope {
  return { scope: directory.scope, reinclude: normalizeDirectoryRules(directory.reinclude) };
}

export function remoteSelectionMismatch(
  config: { setupName: string; include: unknown; exclude?: string[] } & DirectoryScope,
  remoteInclude: unknown,
  configIdentity?: string,
  remoteExclude?: string[],
  remoteDirectory?: DirectoryScope,
) {
  return new RemoteSelectionMismatchError(
    config.setupName,
    config.include,
    remoteInclude,
    configIdentity,
    config.exclude,
    remoteExclude,
    config,
    remoteDirectory,
  );
}

export function formatRemoteSelectionMismatch(
  setupName: string,
  localInclude: readonly string[],
  remoteInclude: readonly string[],
  localExclude?: readonly string[],
  remoteExclude?: readonly string[],
  localDirectory?: DirectoryScope,
  remoteDirectory?: DirectoryScope,
) {
  const comparison = compareSyncInclude(localInclude, remoteInclude);
  const lines = [
    `Synced content differs for sync setup “${stripTerminalControls(setupName)}”.`,
    `Remote-only: ${comparison.remoteOnly.join(", ") || "none"}`,
    `This-device-only: ${comparison.localOnly.join(", ") || "none"}`,
  ];
  if (localDirectory?.scope || remoteDirectory?.scope) {
    lines.push(
      `Remote scope: ${remoteDirectory?.scope ?? "selected paths or legacy"}`,
      `This device scope: ${localDirectory?.scope ?? "selected paths"}`,
      `Remote excluded paths: ${normalizeSyncExclude(remoteExclude).join(", ") || "none"}`,
      `This device excluded paths: ${normalizeSyncExclude(localExclude).join(", ") || "none"}`,
      `Remote re-included paths: ${normalizeDirectoryRules(remoteDirectory?.reinclude).join(", ") || "none"}`,
      `This device re-included paths: ${normalizeDirectoryRules(localDirectory?.reinclude).join(", ") || "none"}`,
    );
  } else if (!sameSyncExclude(localExclude, remoteExclude)) {
    lines.push(
      `Remote excluded paths: ${normalizeSyncExclude(remoteExclude).join(", ") || "none"}`,
      `This device excluded paths: ${normalizeSyncExclude(localExclude).join(", ") || "none"}`,
    );
  } else if (comparison.remoteOnly.length === 0 && comparison.localOnly.length === 0) {
    lines.push(
      "Only ordering differs.",
      `Remote order: ${remoteInclude.join(", ") || "none"}`,
      `This device order: ${localInclude.join(", ") || "none"}`,
    );
  }
  lines.push("Run /sync in TUI to review both content lists and choose what happens next.");
  return lines.join("\n");
}

function stripTerminalControls(value: string) {
  return value.replace(/[\p{Cc}]/gu, "?");
}
