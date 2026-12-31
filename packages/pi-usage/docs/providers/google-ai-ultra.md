# Google AI Ultra

[Provider guides](./README.md) · [Package README](../../README.md)

- Provider ID: `google-ai-ultra` (built-in only; no alias support)
- Semantics: Google AI Ultra subscription quota
- Source: `GET https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota`
- Displayed data: overall remaining/used quota percentage, quota reset time, and per-model usage breakdown when reported
- Statusline examples: `google 98% ↻ 2h30m` or `google quota:98%` when no future reset timestamp is present

## Authentication and origin requirements

Use `/login google-ai-ultra` or a compatible `oauth:credential-source:v1` owner.
Pi must report OAuth, and the provider and current model must use the same Bearer token as an unexpired grant.
Equivalent duplicate grants are accepted. Missing or conflicting grants, API keys (`x-goog-api-key`), and mismatched authorization overrides prevent quota requests.
Requests go only to `https://generativelanguage.googleapis.com` without following redirects, and custom or proxy base URLs fail closed.

If the account changes during a status request, `pi-usage` retries at most once.
An API refresh checks the active account after cache notifications.
If the account changes or Pi commits a selection before the refresh finishes, the API returns `stale-context` instead of the previous account’s quota.
The next countdown update discards a report that the API identified as stale.
“View all” confirms Google after other subscription checks. Before displaying a report, `pi-usage` checks the matching grants and any account selection events.
Removing an unrelated stored login does not affect a named account’s quota.
If a countdown detects that the active grant changed, `pi-usage` clears the stale report and notifies [usage API consumers](../api/usage-v1.md#notifications-usagechangedv1).
Pi does not expose a revision for runtime header overrides. A silent change to an override after the last runtime check is detected on the next refresh.

## Reported data and statusline

- The endpoint uses proto3 JSON encoding, so zero-valued `remainingPercentage` or per-model `usedPercentage` fields may be omitted when equal to `0`.
- A supplied `resetTime` must be a valid RFC 3339 timestamp with a time zone.
- Empty responses without quota percentage, reset time, or model usage entries fail closed rather than reporting zero usage.
- The statusline renders the overall remaining percentage with an automatic reset countdown using the shared [display template](../statusline-display.md).
- Run `/usage` to inspect the full quota bar, reset timestamp, and per-model usage breakdown.
