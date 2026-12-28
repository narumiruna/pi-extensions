# ADR: Bind interactive Pi Sync approval to the current review

## Status

Accepted.

## Context

A startup check can report a remote head without reading the snapshot. Another
process can switch setups while the manager is open. Even with the correct
setup, a short terminal can clip the context above a choice. Neither a startup
hint nor a closed dialog establishes what the user approved.

## Decision

Keep startup observations separate from transfer decisions. Load the snapshot
for a fresh selection review when the user opens it. A busy manager can hide
the baseline without discarding the observation. Keep a still-valid hint on
cancellation or failure before commit. Clear it when the configuration or
baseline no longer matches, a fresh review supersedes the mismatch, or the
operation reaches commit. Later cleanup can fail after data has changed.

In the [manager](../../packages/pi-sync/src/ui/manager-ui.ts), dispatch
setup actions through the guards that compare the displayed configuration
with the current one. Forward live session properties through dialogs so a
session change remains visible to ownership checks.

Require an explicit approval in [merge review](../../packages/pi-sync/src/ui/merge-review.ts).
Start at **No** rather than using a Yes-first prompt. Returning from read-only
details starts a new choice at **No**, even if the previous menu remembered a
selection. Closing the UI alone cannot approve a transfer.

Describe [transfer changes](../../packages/pi-sync/src/engine/sync/transfer-changes.ts)
by comparing effective snapshots. Raw planner decisions can differ from the
files that will actually change. Counts are for review, not authorization.

Use a [scrollable TUI summary](../../packages/pi-sync/src/ui/sync-confirmation.ts).
Enable approval only after every summary row has appeared in the current
layout. Recheck the dimensions before acting on keyboard input without counting
that check as a display. Reflow can change which rows or actions are visible,
so reset the selection and the record of displayed rows on resize. Describe
actions rather than naming keys that may be invalid, aliased, or intercepted
by another binding.

## Consequences

A user may need to page through the summary again or enlarge the terminal.
Cancellation remains available even when no summary row fits. This does not
change the RPC transfer confirmation protocol.

See the [observation](../../packages/pi-sync/test/observation-retention.test.ts),
[setup](../../packages/pi-sync/test/manager-review-safety.test.ts), and
[approval](../../packages/pi-sync/test/merge-review.test.ts) tests.

## Changes during review

Discard both startup results and failures if the settings fingerprint
changes. Neither describes the new setup. Before foreground checks, cancel
the startup task and wait for it to finish. Cancellation alone does not
complete child process and Git ref cleanup.

Retry a reviewed settings draft only after a recoverable I/O error. If the
settings changed or are invalid, reopen the current settings for review.
Reapplying the draft could overwrite data the user did not review.
