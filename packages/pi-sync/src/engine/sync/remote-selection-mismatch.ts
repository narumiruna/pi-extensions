import { normalizeDirectoryRules } from "../policy/directory.js";
import { normalizeSyncExclude, sameSyncExclude } from "../policy/exclude.js";
import { compareSyncInclude, normalizeSyncInclude } from "../policy/include.js";
import type { DirectoryScope } from "../snapshot/snapshot-types.js";
import { formatSelectionMismatch } from "./decision-text.js";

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
  const { localOnly, remoteOnly } = compareSyncInclude(localInclude, remoteInclude);
  const directory =
    localDirectory?.scope || remoteDirectory?.scope
      ? {
          localScope: localDirectory?.scope,
          remoteScope: remoteDirectory?.scope,
          remoteReinclude: normalizeDirectoryRules(remoteDirectory?.reinclude),
          localReinclude: normalizeDirectoryRules(localDirectory?.reinclude),
        }
      : undefined;
  return formatSelectionMismatch({
    setupName,
    local: localInclude,
    remote: remoteInclude,
    localOnly,
    remoteOnly,
    remoteExclude: normalizeSyncExclude(remoteExclude),
    localExclude: normalizeSyncExclude(localExclude),
    sameExclusions: !directory && sameSyncExclude(localExclude, remoteExclude),
    directory,
  });
}
