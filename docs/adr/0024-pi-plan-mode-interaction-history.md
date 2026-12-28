# ADR: Restore Plan interaction instructions at their first request boundary

## Status

Accepted.

## Context

A request can include instructions for questions or discussion before Pi
saves the corresponding custom message. Pi's `sendMessage` does not await
delivery. If publication fails asynchronously or arrives after newer output,
relying on message order alone can change the prefix of the next request.

## Decision

Separate the current interaction mode from the history the model has seen.
Recognize only matching custom messages, not state entries or quoted user
or tool text. Stop looking for the current interaction at the most recent
Plan or Normal transition. An earlier workflow cannot select the new mode.

The [coordinator](../../packages/pi-plan-mode/src/interaction-coordinator.ts)
restores history even when Plan mode is off. Only an enabled workflow needs
a new fallback if the expected instructions are missing. The caller of
[contract reconciliation](../../packages/pi-plan-mode/src/interaction-contract.ts)
is responsible for that check and for persistence.

Save the fallback mode and its first request boundary synchronously in Plan
state before sending the custom message. On later requests, place one copy
at that boundary, including after reload or a switch to another mode.

## Consequences

Exiting Plan mode does not rewrite earlier requests. If compaction removes a
boundary, do not recreate its historical instructions elsewhere. The active
workflow can establish a new boundary if needed.

The [coordinator tests](../../packages/pi-plan-mode/test/interaction-coordinator.test.ts)
cover deferred and lost publication, reload and compaction. The
[contract tests](../../packages/pi-plan-mode/test/interaction-contract.test.ts)
check recognition and workflow boundaries.

A busy session can queue `/plan implement` behind an older run. Arm cleanup
only when the exact handoff reaches context, not when that older run ends.
A restored session has no older run to drain. The generic kickoff does not
identify a plan, so search backward only to the preceding user message or
summary. Accept a completion result only with its matching tool call in
that segment. A proposed plan message or legacy plan block can also
identify the plan without a tool call.
