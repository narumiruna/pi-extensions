# ADR: Recheck ownership before publishing Pi Usage reports

## Status

Accepted.

## Context

A usage query can wait for authentication, target discovery, or other providers.
Meanwhile the user can change accounts or disable a usage source. A successful
response can therefore belong to a different account or an obsolete policy.
Even a late failure can overwrite a newer report or delay its next refresh.

## Decision

Keep the menu, statusline, and API refreshes under the same
[query and publication rules](../../packages/pi-usage/src/usage.ts).
Track the provider's current query **before** authentication or discovery.
Only the current owner can change the account identity, cache, or retry delay.
Keep [transport and authentication checks](../../packages/pi-usage/src/query.ts)
together so adapters share origin checks and error redaction. Where credential
changes trigger retries, resolve selected-model authentication after checking
the provider origin. Otherwise a rotation during that check can leave the old
credential ready to send.

Registering the [API listeners](../../packages/pi-usage/src/usage-api.ts) does
not start a timer, resolve credentials or issue a query. A request must first
have its promise accepted. A rejected offer must not read policy or trigger
invalidations.
An accepted refresh waits for queued settings writes and in-flight menu or
statusline queries for that provider. It waits for completion, not their data.
Cancelling the wait does not cancel those operations. Cache notifications do
not supersede a refresh: the query can cause its own update or eviction.

For opt-in usage sources, apply a saved policy change when the settings file
is replaced, even if the menu has closed. Invalidate affected work and visible
reports in the owning session before another refresh. If the menu can no longer
resume status updates, the active session restarts them. Never update a
replacement session's UI from the old save.

## Consequences

The configured-provider view must recheck the account after waiting for the
current provider. The all-provider view confirms affected accounts together,
including the current one, then checks local policies before display. Serial
checks would leave earlier reports waiting on later providers. A recovered
credential or a changed failure requires another attempt; the same confirmed
authentication failure can be shown without starting a refresh loop.

[Ownership tests](../../packages/pi-usage/test/usage-api-ownership.test.ts)
cover late authentication and discovery results.
[Presentation tests](../../packages/pi-usage/test/usage-api-presentation.test.ts)
cover cancellation while waiting.
[Claude lifecycle tests](../../packages/pi-usage/test/anthropic-lifecycle.test.ts)
and [companion tests](../../packages/pi-usage/test/openai-companion-runtime.test.ts)
cover account changes and saves that outlive the menu.

## Ownership across discovery and session changes

A menu can stop waiting for the Codex model directory without cancelling
the session's shared request. Discovery can refresh the statusline, so
the menu takes ownership of status updates only after discovery.

Compare the full serialized model for API refreshes. The origin or custom
headers can change without a change to the provider or model ID. Track
exposure only for supported providers. Retaining arbitrary provider IDs
would let callers grow session state and trigger a burst of invalidation
events.

On model selection, cancel read-only policy queries, not a confirmed
Codex reset. The reset can already have taken effect. On shutdown, match
the session manager rather than the current session ID. A manager can
switch sessions without another start event, but a different manager
must not release the saved session.
