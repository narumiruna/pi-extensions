# ADR: Keep Goal contracts at their original request boundary

## Status

Accepted.

## Context

Pi can defer a custom message sent during streaming until the turn ends.
An assistant response that started later can then precede the saved
contract. Simply accepting the saved order would change the request prefix
the model already saw.

## Decision

[Reserve a publication ID](../../packages/pi-goal/src/runtime.ts) before
sending. A synchronous listener can reenter publication. Pi does not forward
deferred delivery events to extensions, so acknowledge the ID in the saved
entries, not by matching text. A queued revision supersedes history: if A
is saved and an inactive notice is pending, restoring A needs a new notice.

[Append a missing contract](../../packages/pi-goal/src/goal-contract.ts)
after retained history. For a deferred copy, scan back through messages newer
than `details.sentAt`. Stop at another contract, a missing timestamp or a
timestamp at or before the send time.
Place the copy before the earliest assistant message in that range. Leave it
where Pi put it if there is no such boundary or no valid send time.

Use the send time as the moved copy's timestamp. Pi can ignore assistant
usage if an earlier message in the request has a later timestamp.

## Consequences

Restoration never splits a tool call from its result. A terminal Goal tool
changes state immediately, but the inactive notice waits until Pi has saved
the actual tool result. The [publication tests](../../packages/pi-goal/test/goal-contract-publication.test.ts)
cover reentry and repeated revisions. The [request tests](../../packages/pi-goal/test/goal-cache-contract.test.ts)
check delayed delivery and tool result order.
