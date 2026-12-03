import { createEngineLoaders, type SyncLoaders } from "../src/engine/sync/sync-loaders.js";

export interface EngineTestDependencies {
  loadSyncInspection: SyncLoaders["inspection"];
  loadSyncOperations: SyncLoaders["operations"];
  loadSnapshot: SyncLoaders["snapshot"];
  loadSyncState: SyncLoaders["syncState"];
}
/** Inject fixtures into engine operations without starting an extension session. */
export function createEngineTestLoaders(dependencies: Partial<EngineTestDependencies> = {}): SyncLoaders {
  const defaults = createEngineLoaders();
  return {
    inspection: dependencies.loadSyncInspection ?? defaults.inspection,
    operations: dependencies.loadSyncOperations ?? defaults.operations,
    snapshot: dependencies.loadSnapshot ?? defaults.snapshot,
    syncState: dependencies.loadSyncState ?? defaults.syncState,
  };
}
