# ADR: Count only attributable, complete Analytics records

## Status

Accepted.

## Context

Provider hooks can run to warm the cache without an assistant lifecycle.
A file reader can also encounter the start of a record without its end.
Neither observation establishes a complete run.

## Decision

Discard unclaimed provider metadata at the start of the next agent run.
Do not infer that a recent cache warm belongs to the next assistant response
from elapsed time.

Writers use distinct identities and terminate each JSON record with a newline.
Read only complete frames. An unterminated tail may be a write in progress
or the residue of a crash. A new process uses its own writer file rather
than appending a new record to that tail. Reject corrupted complete frames
and oversized pending records instead of treating them as partial writes.

## Consequences

A partial record can be absent from a snapshot, but it does not invalidate
earlier complete records. See the [provider lifecycle tests](../../packages/pi-analytics/test/extension.test.ts)
and [frame reader tests](../../packages/pi-analytics/test/files.test.ts).
