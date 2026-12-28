# ADR: Treat a Teams workflow as a signed trigger, not a delivery receipt

## Status

Accepted.

## Context

The Teams Workflows trigger with Anyone authentication uses the complete URL
as a credential. Microsoft documents [trigger authentication and the card
envelope](https://learn.microsoft.com/en-us/connectors/teams/#microsoft-teams-webhook)
and [migration from logic.azure.com](https://learn.microsoft.com/en-us/power-automate/triggers-troubleshoot).
Neither the optional `direct/cu/20` route nor a
[generated URL example](https://dev.classmethod.jp/en/articles/aws-step-functions-teams-workflows-new-webhook-url/)
defines a universal URL grammar.

## Decision

Validate the literal commercial HTTPS URL against the
[local allowlist](../../packages/pi-notify/docs/settings.md#microsoft-teams)
before a URL parser can normalize aliases. The route and workflow ID bounds
are local safety limits. Percent-decode query values for validation only:
`+` is a signature character, not a space. Pass the original string to fetch,
including any explicit `:443`, escape case and query order. Send no
Authorization header.

After the bounded response read completes, accept only HTTP 202. Do not
interpret an empty, text or JSON body as a downstream result.
[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.3.3)
distinguishes acceptance from completion. The
[Logic Apps Request documentation](https://learn.microsoft.com/en-us/azure/logic-apps/logic-apps-http-endpoint)
describes signed URLs and default 202 responses without a Response action.
A [workflow example](https://simonscholz.dev/tutorials/microsoft-teams-messages-webhook-workflow/)
reports 202 even when a later step fails. Neither establishes a Teams response
contract.

Limit the encoded card to 24,000 UTF-8 bytes. Count each code point after
JSON escaping so the cost calculation does not repeatedly serialize the
growing message. This local budget cannot guarantee delivery: the
[connector's approximate 28 KB limit](https://learn.microsoft.com/en-us/connectors/teams/#known-issues-and-limitations)
includes rendered elements.

## Consequences

The [provider](../../packages/pi-notify/src/providers/teams.ts) can reject
other valid workflows. Its [tests](../../packages/pi-notify/test/teams.test.ts)
check signed URL preservation and all other 2xx statuses, not live Teams
interoperability. Verify downstream delivery in the workflow run history
and destination chat.
