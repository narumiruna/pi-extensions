# ADR: Adopt a prepared Remote V2 checkpoint only at Pi's threshold

## Status

Implemented in [PR #2373](https://github.com/narumiruna/pi-extensions/pull/2373).

## Context

If preparation starts only when Pi requests compaction, Pi must wait for
the full provider request. Codex can switch to a prepared checkpoint early. In Pi,
returning a compaction draft at `turn_end` would bypass the normal
`session_before_compact` veto and `session_compact` notification.

The branch can also grow while the request runs. The provider has not seen
those new messages. Applying v3 deduplication to the entire retained range
would remove them on replay. Pi's proposed cut can even fall after the first
new message.

## Decision

Prepare a candidate in memory without changing the active checkpoint. Offer
it once at `session_before_compact` for `threshold`, without a retry or custom
instructions. Leave publication to Pi. If the snapshot, request identity or
remaining context budget cannot be verified, use the foreground path rather
than trimming the new messages.

When visible messages follow the snapshot, write a v4 checkpoint.
`compactedThroughEntryId` marks the last covered entry. Choose the earlier
of Pi's cut and the first visible append for `firstKeptEntryId`. Fingerprint
only retained messages covered by the snapshot. Leave new messages outside
`replacementHistory` so Pi replays them once in branch order.

For a snapshot through entry 100 and a branch through entry 120, a cut at
90 stays at 90, but a cut at 110 moves to 101. Both preserve entries 101–120, including
tool calls and their results. Without a visible append, v3 is sufficient.

## Consequences

Other extensions can veto the proposal. A ready response avoids a second
provider call; a pending response can still delay the threshold. Discarded
requests can consume quota. Turning preparation off must not disable v4
replay. Older readers without v4 support cannot resume these checkpoints.

See the [request flow](../../packages/pi-codex-compact/docs/architecture.md#background-preparation),
[cut-point tests](../../packages/pi-codex-compact/test/async-projection.test.ts)
and [Goal veto tests](../../test/codex-compact-goal.test.ts).

### Verify the snapshot against Pi's projection

Capture persisted JSON values before awaiting the provider. Pi returns a
new branch array, but its entries can still change. Prototypes and schema
symbols are not session data. Compare the finalized context as well as the
branch prefix: a `context_edit` can omit or replace an earlier message
without adding a message of its own.

For v3 replay, reconstruct the retained range at the checkpoint's parent.
Pi suppresses older compactions and folds earlier system messages into
the new system checkpoint. Older releases fingerprinted raw entries,
including omitted messages and nested summaries. Accept that format only
if the entire retained raw snapshot matches. In either format, compare
the projected prefix with the current messages so later edits cannot
silently become part of the snapshot.
