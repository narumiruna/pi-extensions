# ADR: Restore edit scope notices at the first model-visible boundary

## Status

Accepted.

## Context

Pi's `sendMessage` does not confirm persistence. A scope notice can arrive
after the next tool call, or compaction can remove it. Sorting by time or
appending the notice to each request would change the history the model saw.

## Decision

Keep the session identities `scope-state`, `scope-contract`, and
`scope-context-anchor` across package renames. Otherwise a restored session
could lose its edit restriction. Preserve historical notice text because
saved anchors depend on the exact model-visible prefix.

Use `context_with_system` to check the full transcript. The legacy context
hook can fold native prompt and tool changes into the leading system message
after an insertion. If the current notice is missing, save its position as a
non-model branch entry before returning the restored notice. Record the
message count and a digest of the prefix. Place a late copy at that same
boundary without moving unrelated messages.

Never turn malformed session entries into model instructions. After
compaction or a branch change, discard stale anchors one at a time.
Recompute the prefix after each removal: the original notice can return to
the transcript and be part of a later valid digest. Keep prior notices across
scope changes and exit. When a contract recurs, assign a new recovery
sequence rather than removing its earlier instance.

## Consequences

Ordinary requests retain the same history. If saving state fails, memory
might already differ from disk. Keep edits blocked rather than assume a
rollback. Failure to save a recovery anchor also blocks edits.

See [notice projection](../../packages/pi-files/src/scope/contracts.ts) and
[session handling](../../packages/pi-files/src/scope/edit-scope.ts).
The [contract tests](../../packages/pi-files/test/contracts.test.ts) cover
repeated notices and compaction. The [runtime tests](../../packages/pi-files/test/runtime.test.ts)
check native prompt and tool changes, and the
[lifecycle tests](../../packages/pi-files/test/lifecycle.test.ts) cover
failed anchor writes.

Keep the existing `pi-scope.json` settings path as well as the session
identities. Renaming the file with the package would lose access to
existing user preferences.
