# Anthropic Claude usage

[Provider guides](./README.md) · [Package README](../../README.md)

**Experimental:** plan limits (On by default) and extra usage (Off by default) read an undocumented Anthropic OAuth usage endpoint. The extra-usage contract is based on one user-reported Enterprise response and the plan-window contract on one Pro response; live Max coverage and provider-disabled response shapes remain unverified.

- Provider ID: `anthropic`
- Semantics: Claude subscription five-hour and weekly plan utilization, plus extra-usage spending and monthly cap; not a prepaid balance
- Source: undocumented `GET https://api.anthropic.com/api/oauth/usage`
- Displayed data: `five_hour` and `seven_day` utilization and reset times; `extra_usage.used_credits`, `monthly_limit`, and derived nonnegative remaining allowance
- Statusline examples: `claude 85% ↻ 2h53m · 98% ↻ 4d4h` with plan windows; `anthropic $20.00 left` with extra usage only

## Setup and settings

Use `/login anthropic` with a Claude subscription, then select an official `anthropic` model. Plan limits appear without further setup. Anthropic API keys show no usage and send no usage request.

Change these in `/usage` → **Settings**, where they apply immediately after a successful save. In RPC mode, edit the user settings file and restart Pi.

| Setting | Settings screen | Controls | Default |
| --- | --- | --- | --- |
| `claudePlanLimits` | **Claude plan limits** | Five-hour and weekly plan limits | `true` |
| `anthropicExtraUsage` | **Claude extra usage** | Extra-usage spend, monthly limit, and remaining allowance | `false` |
| `claudeStatusResetCountdown` | **Claude reset countdown** | Reset countdowns in the statusline; `false` shows `5h`/`wk` labels instead | `true` |
| `claudeStatusPercentage` | **Claude percentage** | Plan limits in the statusline: `"remaining"` or `"used"` | `"remaining"` |

Both features share one request. Pi sends none when both are Off.

| Plan limits | Extra usage | Statusline | `/usage` |
| --- | --- | --- | --- |
| On | Off | `claude 85% ↻ 2h53m · 98% ↻ 4d4h` | Plan limits |
| On | On | Same; the allowance if there are no plan windows | Plan limits and extra usage |
| Off | On | `anthropic $20.00 left` | Extra usage |
| Off | Off | Nothing | Off message |

If the settings file has `"anthropicExtraUsage": false` but no `claudePlanLimits`, plan limits stay Off too. This keeps opt-outs from versions without plan limits; set `claudePlanLimits` to `true` to show them. Changing extra usage in the Settings screen does not change plan limits; `claudePlanLimits` is saved explicitly when needed.
An invalid settings file turns both Off until it is repaired.
See [shared settings](../../README.md#-settings) for the file path, scope, validation, and save behavior.

`/usage` shows plan limits as percentages left with reset times, and extra usage as spend, the monthly spending limit, and the amount left.
Like Codex, the statusline shows only the plan windows. Each shows a countdown to its reset, or its `5h`/`wk` label when no future reset is reported or `claudeStatusResetCountdown` is `false`. These display settings change only the statusline; the detailed report always shows percentages left. Without plan windows, an account with extra usage On shows the allowance: the reported Enterprise example produces `$80.00` used, a `$100.00` limit, and `anthropic $20.00 left`.
The extra-usage allowance is a spending allowance with no inferred reset date. Disabled or incomplete allowance data has no monetary status.

Turning both settings Off prevents Anthropic usage requests and credential discovery.
Changing either setting cancels owned requests and clears previous numerical cache, menu, and status data; a request already sent cannot be recalled.
API keys, unmatched OAuth grants, custom/proxy origins, and authentication overrides cannot inherit subscription usage.

## Authentication and transport

The adapter requires Pi's freshly resolved access token to match a complete OAuth credential from Pi's login or the versioned credential-source protocol.
Provider and selected-model authorization must agree with that token and with the installed Anthropic transport's effective Bearer header, with no additional API-key header.
Pi owns token refresh and persistence; usage cancellation stops its own continuation without cancelling a token rotation that Pi must finish.
The inference model, configured provider, and resolved-auth origins must be official `https://api.anthropic.com` origins.
Only the matched access-token Bearer header reaches the fixed usage route; refresh tokens, model headers, and unrelated SDK headers are not forwarded. Redirects are rejected, requests have deadlines, and responses are size-bounded.

The SDK reads `ANTHROPIC_CUSTOM_HEADERS` outside Pi's resolved-auth result. Authentication or Host entries in that variable are deliberately unsupported, even when another header would override them.
Explicit model/provider Authorization replacements or removals, conflicting OAuth grants, expired grants, and ordinary API-key credentials cannot inherit another login's usage.
Auth behavior is characterized with synthetic credentials through Pi's real runtime and Anthropic SDK transport, including case collisions, null/empty headers, runtime keys, ambient tokens, federation, and refresh failures.

## Response interpretation

`is_enabled` must explicitly be true for monetary reporting. False produces a disabled note without monetary fields; missing data produces an unavailable note.
Currency must be an explicit uppercase three-letter label and `decimal_places` an integer from 0 through 6; neither USD nor cents is assumed.
Amounts must be finite, nonnegative numbers no larger than `Number.MAX_SAFE_INTEGER`. Decimal-string normalization retains fractional minor units without binary subtraction errors.
Zero caps remain zero; usage above the cap remains visible, with zero remaining and an over-limit note. Missing counters do not become zero, and present invalid fields fail the query.
Plan windows are read only from `five_hour` and `seven_day`. Each needs a finite numeric `utilization`; remaining percent is clamped to 0 through 100, and an unparseable `resets_at` omits the reset. Malformed or null windows are omitted without failing extra-usage reporting. With extra usage Off, extra-usage data is not read, so malformed values cannot fail the plan report.
The mirrored `spend` object, `limits` array, model-specific and other weekly windows, extra-usage utilization, and raw disabled reasons are ignored.
The read-only API advertises quota, spend, and reset-time measurements, not balance.

## Contract evidence and live verification

The source contract is the redacted Enterprise-seat response in [issue #1757](https://github.com/narumiruna/pi-extensions/issues/1757), not a published Anthropic API specification.
The plan-window contract comes from one live Pro response, where `/usage` matched [Claude usage settings](https://claude.ai/settings/usage). Max behavior and provider-disabled shapes remain unverified. Fixture tests do not establish broader live compatibility.
An eligible account owner can enable the feature with their own Pi login and compare `/usage` and the statusline with [Claude usage settings](https://claude.ai/settings/usage); no credential sharing is needed.
