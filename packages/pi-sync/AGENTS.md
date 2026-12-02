# Pi Sync Guidelines

## Settings and migration

- Route settings saves through the engine writer and hold its cross-process lock from validation of the latest document through atomic replacement.
- Queue each complete settings mutation before prerequisite awaits and preserve unrelated fields and private permissions.
- Require explicit migration confirmation, serialize state and cache users against the guard, keep legacy state active until migration, and fail closed when old and new roots coexist.

## Engine and lifecycle

- Keep the engine in the Pi process and keep `/sync daemon` free of legacy process control and IPC.
- Refuse writes when legacy ownership is live or uncertain, and never infer that idle older Pi processes are absent from an empty operation lock.
- Use Pi's file mutation queues and settings lock for managed writes, retain cross-process sync locking, and refuse managed local writes when another registered Pi process uses the same agent directory.
- Protect known active session files and recheck session and root identity at write boundaries.
- Keep startup and shutdown transfers behind their existing opt-ins, and let print and JSON modes register presence without changing managed files or doing sync work.
- Keep snapshot content IDs, backend references, and opaque backend revisions distinct, and retain conditional publication for forced transfers.
- Close Git stdin, strip inherited Git control variables, and disable prompts, hooks, pagers, and editors in non-interactive Git subprocesses.
- Serialize Git cache mutations and reconcile remote refs after ambiguous publication failures.
- Defer descendant preflight when replacing an ancestor file with a directory and journal `ENOTDIR` descendants as missing for recovery.

## Interaction model

- Collect credentials in a masked TUI and review one exact backend path during setup.
- Expose storage connections and sync setups as the only managed user concepts.
