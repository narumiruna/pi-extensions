# Recheck AgentFS workspace adapters when upgrading agentfs-sdk

[Workspace](../../packages/pi-agentfs/src/workspace.ts) owns the database
before initialization and opens only `Filesystem.fromDatabase()`.
`AgentFS.openWith()` starts the filesystem, key-value and tool-call schemas
in `Promise.all()`. A rejection can leave other initializers running on a
connection that failure cleanup is about to close. Use a higher-level
opener only if it can initialize just the filesystem and guarantee that
all database work has stopped before cleanup, including on failure.

The SDK's just-bash wrapper treats every access or read error as absence.
An append after an I/O error can overwrite existing data. Only delegate
`exists` and `appendFile` once the wrapper treats only `ENOENT` as
absence. Check the other adapter methods against the installed just-bash
interface and retain the restrictions on links and timestamp changes.

Verify failed initialization, shutdown during startup, append after a read
failure and failed access in the [workspace tests](../../packages/pi-agentfs/test/workspace.test.ts).
