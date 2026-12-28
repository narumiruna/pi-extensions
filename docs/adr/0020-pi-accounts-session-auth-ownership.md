# ADR: Bind Pi Accounts activation and continuation cleanup to the session

## Status

Accepted.

## Context

A credential read can wait behind a refresh. A later selection can then finish
first, or a routine model or turn update can replace the authentication task
without changing the selection. Pi can also retain a connection or conversation
from the previous account, including on Anthropic-compatible gateways that
support continuations. Cleaning up the whole session during background
authentication could close another provider's live socket.

## Decision

The [account menu](../../packages/pi-accounts/src/account-menu.ts) shows
the current session in its main summary. Use the existing action picker for
each provider's new-session default rather than a separate settings screen
with its own key handling. Saving that default does not switch the live session.

Track [explicit activation](../../packages/pi-accounts/src/account-activation.ts)
separately from the session's authentication task. Only the latest explicit
request for the provider can publish a selection. Follow a replacement task
for the same selection. If the caller cancels, stop waiting and detach the
listener without cancelling that session-owned replacement.

Keep provider overlays, runtime keys, and verification under the same
[runtime ownership checks](../../packages/pi-accounts/src/runtime-auth.ts).
A superseded operation cannot publish its credentials. Block requests when
the selected credential cannot be verified rather than using another account.

When the applied identity changes, [defer connection cleanup](../../packages/pi-accounts/src/accounts.ts)
until that provider is selected and the session is idle or preparing its next
request. Pi awaits `turn_start` before preparing the request even though
`ctx.isIdle()` is false. If a later hook changes the active identity during
the run, abort the run instead of continuing the previous account's thread.

## Consequences

Cancelling an activation wait does not roll back a saved selection. Cleanup
can remain pending until the provider is used again. Ordinary requests with
unchanged authentication can retain their continuation.

The [activation tests](../../packages/pi-accounts/test/accounts-protocol.test.ts)
cover supersession and cancellation during replacement.
The [session resource tests](../../packages/pi-accounts/test/session-resources.test.ts)
cover provider switches, changes during a run, and deferred cleanup.

## Request header precedence

[Verify the credential that reaches the provider](../../packages/pi-accounts/src/model-auth-verification.ts).
Codex writes its generated Authorization header last. OpenAI and Anthropic
allow configured headers to override generated credentials. Compare names
without regard to case and use the last value. OpenAI treats null as an
instruction to remove a header. Anthropic and pi-messages discard nulls.

Pi-messages spreads configured headers over a lowercase `authorization`
property. A differently cased property survives alongside it, and Fetch
combines the values. Reject that duplicate even if the credentials match.
