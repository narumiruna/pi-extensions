# ADR: Keep settings writes in request order through commit or rollback

## Status

Accepted.

## Context

Two stores can edit the same file. Waiting for a store's previous promise
before registering a write can let a later request from another store run
first. Cancellation during rename does not tell the caller which bytes won.

## Decision

Register Imagegen, Illustrate and Subagents operations immediately in Pi's
file mutation queue. Track outstanding work separately for shutdown. In
Imagegen a failed registration can settle before an older write, so waiting
for the newest promise alone is insufficient.

[Files scope](../../packages/pi-files/src/scope/settings.ts) and
[Inline](../../packages/pi-inline/src/settings.ts) order requests by the
configured absolute path. A realpath key can change on first creation under
a symlinked directory. Inline also enters Pi's queue. A lexical key does not
merge parent aliases. None of these queues locks out another process.

Wait for an accepted write even if the screen closes. In particular, Files
cannot interrupt a hidden-file save. In Inline, Progress and Subagents,
a successful rename commits the change. Do not turn that success into a
failure because the caller cancelled or temporary file cleanup failed.
Apply the result only to the current session, as in [ADR 0040](0040-session-owned-ui.md).

Imagegen and Illustrate also require a reversible runtime update. Pass copies
to the callback so it cannot change the rollback snapshot. If it returns a
promise, report an error without waiting for it. In Imagegen, publish the
effective settings immediately after applying the runtime change. If the
transaction loses ownership or fails, restore the previous runtime and any
replaced file before releasing the queue. Report failed restoration.
Cancellation must not skip rollback or cleanup.

## Consequences

Keeping rollback in the queue prevents the next read from overtaking it.
Closing a screen can take longer while the write finishes. See the
[Imagegen](../../packages/pi-codex-imagegen/test/settings.test.ts),
[Illustrate](../../packages/pi-illustrate/test/settings.test.ts),
[Inline](../../packages/pi-inline/test/settings.test.ts) and
[Subagents](../../packages/pi-subagents/test/settings.test.ts) tests.
