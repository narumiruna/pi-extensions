# Google AI Ultra

[Provider guides](./README.md) · [Package README](../../README.md)

- Provider ID: `google-ai-ultra` (built-in only; no alias support)
- Semantics: Google AI Ultra subscription quota
- Source: `GET https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota`
- Displayed data: overall remaining/used quota percentage, quota reset time, and per-model usage breakdown when reported
- Statusline examples: `google 98% ↻ 2h30m` or `google quota:98%` when no future reset timestamp is present

## Authentication and origin requirements

Google AI Ultra usage requires an OAuth Bearer access token configured through Pi's `google-ai-ultra` OAuth login.
Plain API keys (`x-goog-api-key`) and non-OAuth credentials fail closed.
Requests go only to `https://generativelanguage.googleapis.com` without following redirects, and custom or proxy base URLs fail closed.

## Reported data and statusline

- The endpoint uses proto3 JSON encoding, so zero-valued `remainingPercentage` or per-model `usedPercentage` fields may be omitted when equal to `0`.
- Empty responses without quota percentage, reset time, or model usage entries fail closed rather than reporting zero usage.
- The statusline renders the overall remaining percentage with an automatic reset countdown using the shared [display template](../statusline-display.md).
- Run `/usage` to inspect the full quota bar, reset timestamp, and per-model usage breakdown.
