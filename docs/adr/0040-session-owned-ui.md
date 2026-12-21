# ADR: Keep session UI failures separate from operation results

## Status

Accepted.

## Context

Pi can replace a session while a picker, a confirmation, a startup task, or a
timer is pending. Even reading a getter on the original context can then
throw. A successful ownership check does not reserve that UI for later use.
During a handoff, either the source or the replacement can become stale.

## Decision

Keep feedback and editor restoration with their original owner. Check local
ownership without reading a retired context. Treat a recognized stale command
as cancelled rather than reporting a failure through the same dead context.
Do not retry an editor write against a new session: it owns a different draft.

Isolate notification, status, widget, and editor failures at the UI boundary.
A timer or detached task must not produce a second failure while reporting
the first one. Allow dialog settlement, rollback, terminal restoration, and
resource cleanup to finish even if feedback fails. Keep a single error route
when a dashboard already reports the result of its confirmation.

Clear a widget while its publisher still owns the key, before invalidating
the generation. A replacement can reuse the same key. In Progress, join
pending settings work even if display cleanup fails: cancellation does not
guarantee the menu or save stopped. Report cleanup and operation errors
together.

Closing a menu does not undo a completed write. For example, Notes and Recall
must not report a failed save just because the display callback failed. Context
Management still reconciles a saved setting after cancellation; reconciliation
failure, not cancellation alone, triggers rollback.

## Consequences

The user may miss a late status update. This is preferable to modifying a
replacement session or repeating a committed operation. This choice does not
permit suppressing storage, transport, or command errors as UI errors.

## Verification

See the [BTW editor tests](../../packages/pi-btw/test/menu.test.ts),
[Recall publication tests](../../packages/pi-recall/test/recall.test.ts),
[Analytics confirmation tests](../../packages/pi-analytics/test/menu.test.ts)
and [settings reconciliation tests](../../packages/pi-context-management/test/settings-menu.test.ts).
