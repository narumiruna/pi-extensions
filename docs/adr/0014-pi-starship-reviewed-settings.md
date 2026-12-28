# ADR: Apply only the Starship settings the user reviewed

## Status

Accepted.

## Context

A user can preview a profile, preset, Gist or chat draft while the active file
changes. Saving a copy is not permission to replace that file. An absent file
means Pi owns the footer, even though Starship can supply defaults for a draft.

## Decision

Use a fixed Gist validation error so untrusted input never appears in it.
Keep profiles independent. Only the apply step can replace active settings.
Reject a profile that was removed, replaced or edited after review. Wait for
the active file's mutation queue, then validate and publish without suspending
between the file and runtime changes. Archive the previous bytes before
replacement. Recheck the candidate, owner and disk state after archiving:
another writer can change the file even during synchronous work.

The profile flow adopts a new loaded revision only after its own successful
apply. Cancellation can end a command without ending its session. Clear its
preview in the same session, but leave a replaced session to lifecycle cleanup.

Use a common collision key across filesystems. Two rounds of Unicode case
conversion handle final sigma and expansions such as ẞ → ß → ss. Reject
case-only renames rather than depend on filesystem behavior.

## Consequences

Flush the recovery file before renaming it. On POSIX, also flush the containing
directory and each new ancestor's parent. Windows skips these directory flushes;
file flushing alone does not guarantee a durable directory entry.

A subsequent flush, read or apply failure must not delete a published recovery
copy. If restoring a quarantined file fails, leave it for recovery. Temporary
file cleanup must not hide the publication result.

Profile and history mutations use a directory lock across cooperating
processes. Fail immediately on contention rather than block the event loop.
After a crash, verify ownership before removing the lock manually; age
alone cannot establish that it is stale. Node has no portable way to
rename without replacement or to anchor these operations to an open
directory. An external editor can still create the destination or replace
a directory between a check and the rename.

See the [publication tests](../../packages/pi-starship/test/command-recovery.test.ts),
[profile store tests](../../packages/pi-starship/test/profile-store.test.ts) and
[profile workflow tests](../../packages/pi-starship/test/command-profiles.test.ts).
