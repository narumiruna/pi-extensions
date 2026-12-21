# ADR: Keep custom interaction cleanup independent of host completion

## Status

Accepted.

## Context

Pi can close a dialog before its asynchronous factory returns a component.
During reset, Pi can also dispose a dialog without resolving `custom()`.
Calling `done()` from disposal would change the list of dialogs while Pi is
iterating over it. That can skip a sibling or restore an old editor draft
after session replacement.

## Decision

In [runCustomInteraction](../../packages/pi-tui-kit/src/custom-interaction.ts),
settle a host-initiated disposal locally as `stale` and ignore late completion
requests. Capture disposal failures instead of interrupting Pi's reset before
it clears the inline blocked status.

Keep ownership of the factory promise even after `done()` resolves the dialog.
Wait for creation, dispose the returned component once, and drain its pending
work before reporting failures to a current owner. Completion aborts owned
work. Suppress only that exact cancellation reason or an `AbortError` caused
by it, not unrelated creation, disposal, or pending-work failures.

Return the error callback's original completion to the runner. Await it and
catch rejection there. An extra promise wrapper can let a queued ownership
change run before the notification check, changing an error into a stale
result. Only notify after that check. See Kit's [error routing contract](../../packages/pi-tui-kit/docs/error-routing.md).

## Consequences

Closing the dialog does not guarantee that the runner has returned. A factory
or pending callback that ignores cancellation can delay settlement.
[Inline host tests](../../packages/pi-tui-kit/test/inline-blocked.test.ts)
check sibling cleanup and draft preservation.
[Lifecycle tests](../../packages/pi-tui-kit/test/custom-interaction-lifecycle.test.ts)
check late components and distinguish cancellation from cleanup failures.
