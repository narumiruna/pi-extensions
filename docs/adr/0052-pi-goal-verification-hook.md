# ADR: Let one optional hook verify Goal completion

## Status

Accepted. See the [v1 extension guide](../../packages/pi-goal/docs/verification-hook.md)
for the hook proposed in [#2386](https://github.com/narumiruna/pi-extensions/issues/2386).

## Context

The worker can claim that all 30 experiments succeeded after checking the
wrong directory. The [built-in checks](../../packages/pi-goal/src/tools.ts)
can reject a stale Goal ID or a contradictory claim, but they do not inspect
the experiment results. The [final report](../../packages/pi-goal/docs/settings.md#final-report)
runs after the Goal completes, too late to send the work back for correction.

## Decision

Keep the completion decision in `pi-goal`. Let one trusted extension supply
an asynchronous check **after the built-in checks pass and before the Goal
transitions to `complete`**. Without a hook, use the existing completion path.

### Tool input and hook contract

[Issue #2409](https://github.com/narumiruna/pi-extensions/issues/2409) revises
the original `summary` input and verifier request field to `evidence`.
Use `goal_complete({ goal_id, evidence })`. The worker must describe the work
and its checks in at most 16,000 Unicode code points. Reject blank evidence.
Treat it as a claim to check, not proof.

`pi-goal` passes the full validated `evidence` and the current Goal's `objective`
to the hook. It keeps `goal_id` for its own ownership checks. The optional
`finalReport` (formerly `completionSummary`) runs after completion. The
managed-run event still carries the worker's evidence in `summary`.

```ts
interface VerificationRequest {
  readonly objective: string;
  readonly evidence: string;
  readonly signal: AbortSignal;
  readonly renew: () => boolean;
}

interface VerificationResult {
  readonly verified: boolean;
  readonly message: string;
}

type VerificationHook = (
  request: VerificationRequest,
) => Promise<VerificationResult>;

interface VerificationEvent {
  provide(hook: VerificationHook): void;
}
```

### One hook per completion attempt

1. For each eligible `goal_complete` call, emit `pi-goal:verify:v1` on
   `pi.events` with a fresh `VerificationEvent`. Do not broadcast the objective
   or evidence.
2. A listener supplies a function by calling `event.provide(verify)` before
   its first `await`. It must not start verification during discovery.
3. Count calls to `provide` only until `emit()` returns. Ignore late calls.
   Wait for dispatch to finish before starting any work, so a conflict
   incurs no reviewer charge.
4. If exactly one hook was supplied, call it once with the request and await
   its result. Require a boolean `verified` and a nonblank `message` for both
   verdicts. Use `verified`, never the message text, to decide the outcome.

The [Pi event bus](https://github.com/earendil-works/pi/blob/v1.11.0/packages/coding-agent/src/core/event-bus.ts)
does not await listeners or propagate their exceptions to the publisher.
Record conflicts inside `provide` and handle them after dispatch. A listener
that fails before calling `provide` is indistinguishable from an absent
listener. Put fallible setup inside the supplied hook so `pi-goal` can report it.

### Outcomes

| Condition | Action for the current Goal |
| --- | --- |
| Built-in check fails | Use the existing rejection path. Do not emit the event. |
| No hook supplied | Complete normally without external verification. |
| More than one hook supplied | Run none. Pause and report the conflict. |
| `verified: true` | Complete normally. |
| `verified: false` | Keep the Goal active. Return `message` to the worker as the tool result. |
| Hook throws, rejects its promise, returns an invalid result or lets its lease expire | Pause and report the error. Do not retry automatically. |
| Session, Goal or attempt is no longer current | Discard the outcome. Do not change the replacement Goal. |

For example, finding only 27 outputs is a valid negative verdict. Return
`Missing experiment outputs: 12, 18, 26.` so the worker can fix them. An
unavailable reviewer is an error, not evidence that the worker missed a file.

### Renewable lease and cancellation

Start one 15-second in-memory lease when the hook starts. A verifier that is
still working should call `renew()` about every 5 seconds. It returns `true`
and resets the deadline to 15 seconds from now. It does not add time
to the old deadline. Once the attempt ends, expires or is cancelled, `renew()`
returns `false` and cannot revive it. There is no lease ID or progress channel.

If the lease expires, Pi cancels the tool call, or the session or Goal
changes, abort the request signal and stop waiting even if the hook ignores
cancellation. Ignore late results. Check the deadline on renewal and result
delivery so a delayed timer cannot admit an expired result.

Follow the [Goal ownership rule](./0023-pi-goal-managed-run-publication.md):
recheck the session, Goal and attempt after synchronous dispatch and after
asynchronous work, before invoking a hook or applying any outcome. An old
attempt must never complete or pause a newer Goal.

## Consequences

`pi-goal` needs no verifier registry, priority, selection UI or new settings.
The extension owns its verification method, model, evidence access,
cost limits and any internal retries. Renewal indicates activity, not proof
of progress or a total spending limit. A worker can submit a new completion
attempt after correcting rejected work.
