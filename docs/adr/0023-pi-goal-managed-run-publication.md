# ADR: Keep Goal transitions under one owner during managed-run publication

## Status

Accepted.

## Context

A managed-run listener can cancel a Goal or start another one before the
publisher returns. If the old transition then updates the UI, restores a
failed prompt or schedules work, it can overwrite the listener's changes.
Deferring every notification would also prevent cancellation before kickoff.

## Decision

Give each extension factory one [GoalRuntime](../../packages/pi-goal/src/runtime.ts).
Keep command mutations separate from event wiring, but share the runtime
across both. Prompt delivery, continuation, waits, limits and recovery must
use the same ownership checks and persistence order. Delegate tool availability
and timer mechanics without giving those helpers independent transition state.

Keep persisted Goal state authoritative. A notification failure must not
interrupt persistence. Publish the active state synchronously so a listener
can cancel before kickoff. Recheck session and Goal ownership before acting
on the result, including before rolling back a failed delivery.

Reserve pending recovery from a length stop before publishing progress or
final state. A listener that enters `goal_wait` must invalidate this pending
work just as it invalidates provider-error recovery. A later length stop can
make a new reservation. Only a matching compaction event confirms recovery.

Close the managed run before queuing its terminal notification as a microtask.
Skip the notification if the session generation changes.

## Consequences

A terminal listener can start a new Goal after the old transition's synchronous
cleanup. The [protocol tests](../../packages/pi-goal/test/goal-run-protocol.test.ts)
cover cancellation before kickoff, replacement by listeners and shutdown.
The [factory tests](../../packages/pi-goal/test/goal-factory-isolation.test.ts)
check that child sessions do not take over pending work.
