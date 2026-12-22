# Pi Sync architecture

## System context

Pi loads `/sync` as a single extension. The workspace uses [src/index.ts](../../packages/pi-sync/src/index.ts);
the package registers the generated `dist/index.ts`. Both load the same session binding.
The extension owns transfer policy, confirmation and local recovery for Git, WebDAV and S3-compatible storage.
[SyncBackend](../../packages/pi-sync/src/engine/backends/sync-backend.ts) owns remote storage, including revision comparison and publication guarantees.

## Components and boundaries

The arrows show dependencies, not the order of writes.

```mermaid
flowchart TD
  Pi[Commands and lifecycle] --> Client[Session binding and transfer lock]
  Client --> Ops[Transfer and Merge]
  Client --> Legacy[Legacy owner guard]
  Ops --> Plan[Planning]
  Ops --> Recovery[Recovery]
  Ops --> Storage[Snapshot, state, settings and backends]
  Recovery --> Storage
  Storage --> Rules[Policy]
  Ops --> Rules
  Ops --> Host[EngineHost]
  Adapter[Local TUI and RPC adapters] -. implement .-> Host
```

- [Planning](../../packages/pi-sync/src/engine/planning) uses facts that the caller has already verified.
  [Policy](../../packages/pi-sync/src/engine/policy) owns selection, path identity, collisions and portable file validation. Neither layer accesses the filesystem, network or host.
- [Transfers](../../packages/pi-sync/src/engine/transfer) and [Merge](../../packages/pi-sync/src/engine/merge) own validation and write decisions.
  [EngineHost](../../packages/pi-sync/src/engine/host.ts) passes display data and typed choices to the [local adapter](../../packages/pi-sync/src/runtime/local-host.ts).
  Review requests contain the data needed for the prompt, not a backend handle or a configuration document.
- TUI and RPC share [the diff comparison](../../packages/pi-sync/src/engine/sync/sync-queries.ts). RPC loads the query module directly.
  Neither diff path statically imports transfer or merge workflows. Diff is read-only, but backend diagnostics can run write probes.
- [History](../../packages/pi-sync/src/engine/transfer/history.ts) owns snapshot selection, WebDAV repair and dispatch to [rollback](../../packages/pi-sync/src/engine/transfer/sync-rollback.ts).
  The application adapter checks session ownership and local recovery before writes. Browsing History does not authorize a repair or rollback.
- [Compatibility](../../packages/pi-sync/src/engine/compatibility) accepts historical preferences without activating them.
  The active import graph excludes the retired resolver, package-version override and continuous scheduler.
  The [legacy owner check](../../packages/pi-sync/src/runtime/legacy-owner.ts) still blocks unsafe writes.
- Storage imports the shared policy directly. It can use only these helpers from `engine/sync/`:
  `json-document`, `session-merge` and `text-merge` for content checks, `signals` for cancellation,
  and `sync-errors` and `sync-error-guidance` for diagnostics. None starts a transfer.

## Key flows

1. [Application operations](../../packages/pi-sync/src/sync/sync-operations.ts) bind the session, acquire the operation lock and check local recovery.
   [Sync](../../packages/pi-sync/src/engine/sync/sync-mutations.ts) checks for pending evidence before routing to initial sync or a merge with a baseline.
2. If a manual review must release the lock, [reviewOutsideLock](../../packages/pi-sync/src/engine/state/lock.ts) reacquires it only on approval.
   The operation rechecks the owner, configuration, state and data before writing. Automatic work uses separate [authorization](../../packages/pi-sync/src/engine/sync/automatic-policy.ts), not an interactive approval.
3. [Publication](../../packages/pi-sync/src/engine/transfer/publish.ts) records intent before the remote commit. After an uncertain result, [receipt verification](../../packages/pi-sync/src/engine/recovery/publication-recovery.ts) checks the remote head and snapshot without publishing again.
4. Normal completion and restart use [one journal completion path](../../packages/pi-sync/src/engine/recovery/merge-recovery.ts).
   It can recognize an accepted baseline, finish a verified apply, or retire a candidate proved inactive. Insufficient evidence stops recovery and preserves the journal and backup.
   [Local transaction recovery](../../packages/pi-sync/src/sync/local-recovery.ts) remains separate.

## Entry points and checks

The [source and build audits](../../packages/pi-sync/test/build-runtime.test.ts) check runtime imports, type imports and re-exports.
They also follow static imports from the diff entry points in both source files and generated chunks. Only these forwarding modules remain:

| Module under `packages/pi-sync/src/` | Consumer and reason |
| --- | --- |
| `index.ts` | Pi workspace registration and the runtime builder need the same default extension. |
| `sync.ts` | For compatibility, `parseOptions()` returns mutable `CommandOptions` here. The internal parser returns `ParsedOptions`. The extension does not import this entry at startup. |
| `types.ts` | Existing TypeScript consumers can import the compatibility types without a runtime import. |
| `engine/sync/sync-operations.ts` | The protected application adapter loads engine operations on first use. |
| `ui/attention-widget.ts` | Session attention loads the Kit widget on demand and can handle a failed import. |

Use [the backend contract](../adr/0002-pi-sync-backend-contract.md), [portable selection](../adr/0004-pi-sync-portable-selection-policy.md) and [interactive approval](../adr/0031-pi-sync-interactive-transfer-approval.md) when changing a write path.
