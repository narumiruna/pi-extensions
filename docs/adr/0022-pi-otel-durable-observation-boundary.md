# ADR: Observe committed durable work without driving recovery

## Status

Accepted.

## Context

Conversation callbacks can arrive before attachment resolves and can expose
partial work that never reaches storage. A slow exporter can also fall behind
the host. Replaying a view as execution history would invent span starts.
Waiting for a submission to finish could resume paused recovery.

## Decision

Use the latest view as a baseline, not a transcript. Await the outer read-only
Harness commit because a table read alone does not join earlier publications.
Select the baseline, enable commit delivery and acquire the trace without
yielding. This includes early callbacks in the baseline and lets commits
triggered by trace callbacks enter the queue.

Record projections in source callbacks. Defer Session calls, host callbacks
and export until the source stack unwinds. At the queue limit, replace pending
source history with the latest committed snapshot. It already includes the
overflowing commit. Do not replay entries or infer starts from partial
messages or running slots.

Keep explicit submission requests in order across overflow. Their promises
remain pending until reconciliation or cancellation. Read committed status
with `status()`, not `wait()`, and resolve answers by committed answer ID,
not by the last assistant message or streamed text.

## Consequences

The [observer](../../packages/pi-otel/src/durable.ts) can report incomplete
history. A submission that starts and finishes within a gap may require its
host to supply the ID. The [attachment tests](../../packages/pi-otel/test/durable-compatibility.test.ts)
cover early callbacks. The [delivery tests](../../packages/pi-otel/test/durable-delivery.test.ts)
cover reentrant submission and requests held across overflow.

Within one publication, resolve submission correlation before creating run
children. Isolate each failed read so the other records still reach the
observer. Process starts, then result entries, then retries and terminal
tasks. Otherwise a task could close before its own result arrives.

Exporter callbacks can reenter disposal. Mark a span ended and release its
SDK handle before calling the exporter, so the recorder does not retain
payloads or end the span twice. Publish the disposal promise before
cancelling or detaching so reentrant callers join the same cleanup.
