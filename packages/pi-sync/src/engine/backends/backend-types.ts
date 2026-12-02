import type { SnapshotSelection } from "../snapshot/snapshot-types.js";
export interface ResolvedS3StorageProfile {
  kind: "r2" | "s3-compatible";
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface ResolvedS3Destination {
  bucket: string;
  prefix: string;
  namespace: string;
}

export interface ResolvedS3Backend {
  type: "s3";
  profile: ResolvedS3StorageProfile;
  destination: ResolvedS3Destination;
}

export interface ResolvedWebDavStorageProfile {
  kind: "webdav";
  url: string;
  username: string;
  password: string;
}

export interface ResolvedWebDavDestination {
  path: string;
  namespace: string;
}

export interface ResolvedWebDavBackend {
  type: "webdav";
  profile: ResolvedWebDavStorageProfile;
  destination: ResolvedWebDavDestination;
}

export interface ResolvedGitStorageProfile {
  kind: "git";
  remote: string;
}

export interface ResolvedGitDestination {
  branch: string;
  directory: string;
  namespace: string;
}

export interface ResolvedGitBackend {
  type: "git";
  profile: ResolvedGitStorageProfile;
  destination: ResolvedGitDestination;
}

export type ResolvedSyncBackend = ResolvedS3Backend | ResolvedWebDavBackend | ResolvedGitBackend;

export interface LatestPointer {
  version: number;
  profile: string;
  snapshot: string;
  sha256: string;
  createdAt: string;
  machine: string;
  syncSessions?: boolean;
  selection?: SnapshotSelection;
}

export interface RemoteObject<T> {
  value?: T;
  etag?: string;
  missing: boolean;
}
