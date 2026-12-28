# ADR: Validate historical context before replaying the system prompt

## Status

Accepted.

## Context

Pi follows parent links without checking for cycles. Checking every stored
message before projection would also reject valid history: compaction can
discard a broken checkpoint, and an edit can replace a malformed message.
Clipping the displayed prompt does not bound the work Pi does to build it.

## Decision

In [ancestry.ts](../../packages/pi-inspect/src/ancestry.ts), check entry
structure, unique parent links, cycles and path length before calling Pi.
Use [native selection](../../packages/pi-inspect/src/native-projection.ts)
to validate the retained checkpoint and effective edits, then check the
projected messages. Allow missing or null content on ordinary legacy system
messages as Pi does. Checkpoint messages enter replay directly and must pass
validation without that normalization.

Before replay, [check](../../packages/pi-inspect/src/system-message.ts) the
current and previous system inputs separately. Count raw lengths without
serializing tool metadata. Charge for fragment separators and block traversal
even when the text is empty, so many small inputs cannot bypass the limit.

Cache raw entries and their historical projections by entry ID. Keep live
calls out of both the browser detail cache and the server's static snapshot
cache. Read them from the latest snapshot so an evicted result cannot
survive in historical detail.

When filtering history, stop an ancestor walk at a node already in the
result. Each match starts its own walk, so each parent edge needs only
one visit even in a long linear history.

## Consequences

An unsafe preview is unavailable, but the inspector can still show bounded
raw evidence. The [checkpoint tests](../../packages/pi-inspect/test/seventh-review.test.ts)
and [replay tests](../../packages/pi-inspect/test/eighth-review.test.ts)
cover selection and rejection before native concatenation.
