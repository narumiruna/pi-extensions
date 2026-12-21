import { GitSyncBackend } from "../src/engine/backends/git/git-backend.js";
import { S3SyncBackend } from "../src/engine/backends/s3/s3-backend.js";
import type { SyncBackend } from "../src/engine/backends/sync-backend.js";
import { WebDavSyncBackend } from "../src/engine/backends/webdav/webdav-backend.js";
import type { AnySyncConfig } from "../src/engine/settings/settings-types.js";

export function createSyncBackend(config: AnySyncConfig): SyncBackend {
  switch (config.backend.type) {
    case "s3":
      return new S3SyncBackend(config.backend);
    case "webdav":
      return new WebDavSyncBackend(config.backend);
    case "git":
      return new GitSyncBackend(config.backend);
  }
}
