# ADR: Keep raw footer statuses authoritative during metadata updates

## Status

Accepted.

## Context

An idle presentation hides a status. A delayed snapshot could therefore
hide new work if a raw value changes and then returns to its old text.
Payload getters, proxy traps and raw-map reads can also deliver a newer
event before the current handler finishes.

## Decision

Subscribe before requesting a snapshot. Reject late replies for keys with a
live update or observed raw replacement, even when the text matches again.
Only an accepted envelope for the same key can supersede an update in flight.
Read fields once, then copy the raw map and check ownership again. If another
key changes during the read, drop the uncertain presentation for the current
key without clearing its sibling.

Use compact metadata only for an exact raw match. Withdrawals and invalid
live data restore raw rendering. Sanitize compact text separately so raw
pull request links still work. Isolate failures in raw-map access,
subscription, snapshot requests, rendering and cleanup from the rest of
the footer and event bus. A failed snapshot request leaves the listener live.

## Consequences

The footer can lose compact formatting rather than hide an active status.
A raw change that returns to the same text between observations is invisible
unless the publisher sends an update or withdrawal.

See the [protocol](../../packages/pi-statusline/docs/extension-status-protocol.md),
[consumer](../../packages/pi-statusline/src/extension-status-metadata.ts)
and [reentrant delivery tests](../../packages/pi-statusline/test/extension-status-metadata.test.ts).

The [GitHub PR publisher](../../packages/pi-github-pr/src/github-pr.ts)
links only the PR number, and only when a URL and terminal support allow
it. Use the first complete OSC 8 link from the raw status. A plain status
such as `PR gh missing` cannot supply a clickable number.
