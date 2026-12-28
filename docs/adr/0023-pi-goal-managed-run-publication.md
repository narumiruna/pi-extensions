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

## Session and recovery boundaries

Start the [event handlers](../../packages/pi-goal/src/lifecycle.ts) active.
Late loading can skip `session_start`. After `session_shutdown`, ignore queued
events and detached prompts before reading the context. Replacement or
reload invalidates its getters.

Check for registered Goal tools without enabling missing tools. Registration
keeps the schema stable, but an allowlist or another policy can restrict it.
Clone the full Goal when appending state because Pi retains custom entries
by reference. Resume and edit can persist activation before the owned prompt
starts. On reload, apply any pending safety reset before checking old limits.

Pi decides whether to retry and runs the retry. Goal tracks ownership:

- An overflow can fail again without another `session_before_compact`.
  Claim that recovery on failure. Record compaction cancellation against
  the matching ended run because `agent_settled.aborted` can omit it.
  Independent manual compaction must not pause a Goal.
- Threshold compaction can follow a provider error without retrying it.
  Keep the error pending until settlement instead of starting a new turn.
  Retain the ended Goal ID because cancellation during backoff or after
  `agent_end` may produce no further assistant or compaction event.
- A successful native response ends the quota policy for that retry, not
  Pi's ownership. Clear the policy before a settings or model event, even
  in a manual run or an unfinished tool loop. For errors, let `agent_end`
  distinguish usage limits, blocked runs and retryable failures before a
  safety pause. Recheck limits and tools at settlement because native work
  can change them after `agent_end`.

## Distinguishing new input from retries

Streaming input is queued before delivery. Keep owned markers until
`message_start`. Track other input by delivery mode: Pi delivers steers
before follow-ups, even for identical text queued in reverse order. A
steer must not consume a follow-up's protection from cleanup. Do not claim
a follow-up at run start while a steer is pending. Skills, templates and
later handlers can change text, so use the same priority when matching by
delivery order instead of fingerprint. Bound the queue and clear it at
settlement.

Pi retries can start directly at `agent_start`. Clear the abort guard for
a normal prompt at `before_agent_start`. For unknown runs, wait for
`message_start` because custom follow-ups have no input event. A current
follow-up clears the guard. Otherwise abort guarded recovery during context
transformation, before the provider adapter receives the signal.

Pi saves assistant usage at `message_end` before tool execution. Charge
that usage at the tool boundary. When blocking a stale tool call or a
disallowed wrap-up call, also abort the turn. Returning only a blocked
result can trigger repeated model calls and consume quota without limit.
