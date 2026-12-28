# ADR: Measure Stamp intervals from the latest user on the active branch

## Status

Accepted.

## Context

Compaction can remove user messages from model context. A session tree can
also contain later messages on abandoned branches. Neither view reliably
identifies the user message that started the current interval.

## Decision

Use the active branch entries for since-user measurements. At user
`message_end`, reset the cost accumulator and start scanning for new usage
at the current branch length. Pi appends the user entry after that hook.

By assistant completion, the earlier user entries are persisted. Search
backward on the active branch and stop at the first user message. If its
timestamp is invalid or later than completion, omit elapsed time rather
than measuring from an older request.

## Consequences

Tool loops and retries can span one interval, but a new user message resets
it even when timing data is missing. Later navigation or compaction does
not recalculate a recorded duration.

See [Stamp capture](../../packages/pi-stamp/src/stamp.ts),
[elapsed time tests](../../packages/pi-stamp/test/time-since-user.test.ts)
and [cost reset and resume tests](../../packages/pi-stamp/test/stamp.test.ts).

Keep the stored metadata format independent of display parsing. Use Kit
to sanitize terminal output, but retain the historical normalization of
unsafe characters and whitespace in snapshots so a renderer change does
not change the saved text.
