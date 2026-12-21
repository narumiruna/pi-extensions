# ADR: Preserve the request history the model has seen

## Status

Accepted. Consolidates ADRs 0024 (Plan mode), 0025 (Files) and 0047 (Goal).

## Context and Problem Statement

Pi's `sendMessage` does not wait for delivery. The model can receive an
instruction before Pi saves its custom message. During streaming, Pi can save
a later assistant response or tool call first. If the next request follows
that saved order, its opening messages no longer match what the model saw.

## Decision Drivers

- Keep earlier instructions in place when the user changes or exits a mode.
- Distinguish late delivery from a new instruction with identical text.
- Restore only what the retained history supports after reload or compaction.

## Considered Options

- **Use saved message order.** This preserves storage order but can put an
  instruction after the response it governed.
- **Sort by time or append the notice to every request.** This can reorder
  unrelated messages or repeat an instruction the model already saw.
- **Recover the original request boundary.** Each package needs evidence
  of where its instruction appeared, but unrelated messages stay in order.

## Decision Outcome

Separate the current state from the instructions already shown to the model.
Place a late message once at its original position when the retained
history identifies that position. Never split a tool call from its result.

### Plan mode

Identify the [current interaction mode](../../packages/pi-plan-mode/src/interaction-contract.ts)
from matching custom messages, never from state entries or quoted user or
tool text. Stop at the most recent Plan or Normal transition so an earlier
workflow cannot select the new mode.

The [coordinator](../../packages/pi-plan-mode/src/interaction-coordinator.ts)
restores history even when Plan mode is off. Only an enabled workflow can
add missing instructions for questions or discussion. Before sending them,
the coordinator saves the fallback mode and its first request boundary
synchronously in Plan state. Restore one copy there after reload or a mode
change. If compaction removes that boundary, do not move old instructions
elsewhere. The active workflow can establish a new boundary if needed.

### Files

Retain the session identities `scope-state`, `scope-contract` and
`scope-context-anchor` across package renames so restored sessions keep their
edit restrictions. Preserve historical notice text: saved positions depend
on the exact prefix the model saw. Never turn malformed entries into instructions.

Use `context_with_system` to inspect the full transcript. The legacy hook can
fold native prompt and tool changes into the leading system message after
an insertion. When a notice is missing, [save its position](../../packages/pi-files/src/scope/edit-scope.ts)
as a branch entry hidden from the model before returning the restored notice.
Record the message count and a digest of the prefix. Place a late copy there.

After compaction or a branch change, [discard stale anchors](../../packages/pi-files/src/scope/contracts.ts)
one at a time. Recompute the prefix after each removal: an original notice
can return and form part of a later valid prefix. Keep prior notices across
scope changes and exit. Give a recurring contract a new recovery sequence
instead of removing the earlier instance.

### Goal

[Reserve a publication ID](../../packages/pi-goal/src/runtime.ts) before
sending because a synchronous listener can publish again. Pi does not forward
deferred delivery events to extensions. Confirm delivery by finding the ID
in saved entries, not by matching text. A queued revision takes precedence:
if an inactive notice is pending, restoring the previously saved active
Goal requires a new notice.

[Append a missing contract](../../packages/pi-goal/src/goal-contract.ts)
after retained history. For a deferred copy, scan backward through messages
newer than `details.sentAt`. Stop at another contract, a missing timestamp or
a timestamp at or before the send time. Move the copy before the earliest
assistant message in that range. Without a valid send time or such a message,
leave the copy where Pi put it.

Use the send time as the moved copy's timestamp. Pi can ignore assistant
usage if an earlier message in the request has a later timestamp.

### Consequences

Exiting a workflow does not rewrite earlier requests. Files blocks edits
if saving state or a recovery anchor fails: memory might already differ
from disk, so rollback cannot be assumed. A terminal Goal tool changes
state immediately, but its inactive notice waits until Pi saves the actual
tool result.

### Confirmation

- **Plan mode:** [Coordinator tests](../../packages/pi-plan-mode/test/interaction-coordinator.test.ts)
  cover delayed or lost publication, reload and compaction.
  [Contract tests](../../packages/pi-plan-mode/test/interaction-contract.test.ts)
  check message recognition and workflow boundaries.
- **Files:** [Contract tests](../../packages/pi-files/test/contracts.test.ts)
  cover recurring notices and compaction. [Runtime tests](../../packages/pi-files/test/runtime.test.ts)
  check native prompt and tool changes. [Lifecycle tests](../../packages/pi-files/test/lifecycle.test.ts)
  check that failed anchor writes block edits.
- **Goal:** [Publication tests](../../packages/pi-goal/test/goal-contract-publication.test.ts)
  cover reentry and repeated revisions. [Request tests](../../packages/pi-goal/test/goal-cache-contract.test.ts)
  check delayed delivery and tool result order.
