# ADR: Count future Progress replies by consumed user messages and settlement

## Status

Accepted.

## Context

A user can arm automatic widget compaction while Pi is already preparing a
reply. Pi can start a run before Progress loads its settings, or another
extension can delay the start hook. Counting the next start event would let
the current reply consume a rule intended for a future reply.

## Decision

Check for an active cycle after settings load and when arming the rule. If
Pi is busy without a run signal, provisionally exclude that work until a run,
maintenance event or return to idle identifies it. At `before_agent_start`,
carry forward automatic pre-run compaction or provisional preparation, not
an unfinished earlier run. Keep retries and queued continuations in the
same cycle until `agent_settled`.

Count only a user-role `message_start` as consumption. Input submission can
reveal a return to idle after preparation or maintenance without settlement,
but neither submission nor a custom message proves a user message ran.

[Subagents](../../packages/pi-subagents/src/widget.ts) uses the same boundary.
Track preparation and run events while settings load. A busy session can be
navigating or compacting manually, so discard provisional work on maintenance
or confirmed idle. An extension-generated user message also counts when
consumed. The [widget tests](../../packages/pi-subagents/test/widget-presentation.test.ts)
cover delayed preparation and navigation.

## Consequences

Only a successful eligible future cycle can satisfy the reply rule. Manual
compaction, navigation and failed preparation do not count as replies.
If the host reports idle late, Progress can wait one extra reply.

See [cycle tracking](../../packages/pi-progress/src/progress-widget.ts)
and [event tests](../../packages/pi-progress/test/progress-event-compaction.test.ts).

A startup settings read belongs to its session and branch. If clearing
the previous widget fails during a session or branch change, cancel the
read and invalidate its generation. Do not acquire the new session's UI
until the previous owner has released it.
