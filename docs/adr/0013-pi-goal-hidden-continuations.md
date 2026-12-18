# ADR: Submit hidden Goal continuations during settlement

## Status

Accepted.

## Context

An unfinished Goal can continue without a new user prompt. Sending those
instructions with `sendUserMessage` adds a user entry to the session. Extensions
that count user messages cannot distinguish that entry from user activity.
Moving the request earlier, to `agent_end`, can race Pi's retries, compaction,
and queued work.

## Decision

Keep the normal dispatch inside `agent_settled`. Submit a hidden custom message
with `triggerTurn: true` and `deliverAs: "followUp"`. Use the same transport
when a Goal wait expires. Keep explicit Goal commands and completion reports
separate. Pi stores a custom entry but projects its text into the model request.

Bind each delivery to the current session, Goal ID, iteration and a fresh marker.
Check ownership again when Pi delivers the message and before using it for
model work. A copied prompt is not authorization. Classify the delivery as
automatic even on hosts that omit custom `before_agent_start` events. Do not
let a late delivery consume a replacement ticket.

Keep admitted messages in the model history for retries and prompt cache reuse.
Filter rejected instructions before the request. Where Pi supports context
edits, also omit the rejected entry from the session projection at `turn_end`.
Otherwise, save the rejected entry ID and filter later requests. A replay shares
the original marker but has a different entry ID. Keep the admitted original.

## Alternatives

- **Keep a synthetic user prompt.** This preserves the old input hooks but also
  records activity that the user did not initiate.
- **Submit from a later task, everywhere or just in the TUI.** Sometimes this
  lets another prompt run first. But a prompt that Pi took off the queue can
  still be waiting for an input handler. Both public queue checks can then
  look clear, and the callback can overtake that prompt. A print host may also
  finish and dispose of the session before the callback runs.

## Consequences

[Pi 1.9.0](https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/src/core/agent-session.ts#L1165-L1186)
awaits each action requested during settlement in submission order. Submitting
inside the hook preserves the position of a prompt already first in that batch.
It does not reserve the next run. An outer batch can still be waiting when a
nested run settles. Goal yields to visible pending work; it cannot guarantee
priority for every prompt or remove a job Pi has already queued.

## Verification

The [runtime tests](../../packages/pi-goal/test/goal-runtime-smoke.mjs) use a
real Pi session and a faux provider to check model requests, session roles,
queued work and recovery. The [continuation tests](../../packages/pi-goal/test/goal-continuation.test.ts)
exercise ticket ownership and cancellation. See [#2255](https://github.com/narumiruna/pi-extensions/issues/2255)
for the scope and [continuation lifecycle](../../packages/pi-goal/docs/continuation-lifecycle.md)
for the event sequence.
