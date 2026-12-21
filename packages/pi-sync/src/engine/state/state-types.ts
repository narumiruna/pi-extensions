export interface SyncState {
  version: number;
  profile: string;
  lastAppliedSnapshot?: string;
  lastRemoteRevision?: string;
  lastRemoteEtag?: string;
  lastFileHashes: Record<string, string>;
  include?: string[];
  exclude?: string[];
  scope?: "agent-directory";
  reinclude?: string[];
  localFields?: string[];
  lastObservedSnapshot?: string;
  lastObservedRevision?: string;
  unresolved?: { paths: string[]; artifact: string }[];
  syncFiles?: string[];
  syncSessions?: boolean;
  extraFiles?: string[];
}

export interface LockFile {
  version?: 2;
  id: string;
  pid: number;
  command: string;
  startedAt: string;
}
