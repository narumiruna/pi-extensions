# OpenAI Codex

[Provider guides](./README.md) · [Package README](../../README.md)

- Provider ID: `openai-codex` (legacy; not an alias for native `openai`)
- Semantics: ChatGPT consumer subscription limits
- Source: the Codex usage, history and earned-reset endpoints using Pi's resolved runtime authorization
- Displayed data: returned duration-based windows, resets, credits, earned usage-limit resets, and additional model buckets
- Reset mutation: `POST /wham/rate-limit-reset-credits/consume` with a unique redemption request ID and, when available, the selected opaque credit ID
- Statusline examples: `codex 59% ↻ 2h30m · 61% ↻ 2d15m`, `codex fast 59% ↻ 2h30m`, or `codex spark 100% ↻ 2h30m`

The statusline selects a returned bucket that matches the current Codex model when one is available.
`pi-usage` has no Codex CLI fallback because the CLI may be logged into a different account than Pi's active runtime account.
The provider-owned reset endpoints may change without notice.

## Usage history

With a current built-in `openai-codex` model and a ready quota report, select **/usage → Usage history** in TUI or RPC. Select one report, then a period or day for details. Use **Back** to change reports. **Refresh history** checks the account plan again and starts a new snapshot. It does not change the plan or spend credits.

**Experimental:** these are undocumented, read-only ChatGPT backend requests. The extension checks Pi's current OAuth grant and sends only the matching bearer and account ID as credentials to `https://chatgpt.com/backend-api/wham/`. It calls `accounts/check` on entry and refresh, not during statusline updates. It requests only the selected report. The account's server plan determines the choices:

| Report | Available for | Meaning |
| --- | --- | --- |
| Plan history | Personal | Five-hour and weekly allowances from `usage/plan_limit_history?days=7`. Select **5-hour limits** or **Weekly limits**. |
| Daily usage | Personal | Relative usage by surface, model, feature or turn start. Legacy reports can explicitly specify credits or lack attribution. These values are not token counts or percentages. |
| Credits | Personal | Signed credit events by surface. This is neither the current balance nor a guaranteed complete ledger. |
| Messages | Personal | Turns by client or model, not the number of tokens. |
| Workspace usage | Workspace | Reported text tokens by model or token type: uncached input, cached input and output. |
| Workspace credits | Workspace | Signed credits by surface, model or speed. Some plans also support reasoning effort. |
| Plugins and Skills | Both | Invocation counts for the top returned items only. |

**Plan history** covers seven days, not seven daily totals. The two allowance windows overlap. Do not add them together. Each percentage uses that period's full allowance, including the percentages in model, surface, thread source and turn trigger details. An amount can exceed 100%. Unknown usage is not zero. **Current** refers to the snapshot time, not the local clock. Check for incomplete accounting, missing periods and approximate values before comparing with current limits.

Other reports start with seven UTC calendar days, including the day you opened history. Choose **Show 30 days** or **Show 7 days** to change the range. Missing dates are omitted. Bars compare magnitudes within this report; read the number for the sign. The extension reuses the last response for local grouping and credit-event filtering. History is not saved to disk, included in usage API v1 or collected from Pi sessions.

If any day lacks attribution, **Daily usage** uses legacy data for the entire range. Legacy relative usage groups models below 1% of the range under **Other**. In **Messages**, **Other** includes turns not assigned to a client or model.

Access requires `/login openai-codex`, not an API key, alias, proxy, native `openai` login or companion view. Credential rotation or an account change can require reopening `/usage`. If a report is unavailable, other reports and current quota remain independent. See [recovery and verification](../operations.md#check-codex-usage-history).

## Statusline settings

Choose **Settings** in `/usage` to edit these user-scoped preferences in TUI mode.
For manual JSON edits, use the [shared settings file](../../README.md#-settings) and run `/reload`.
These settings change only statusline formatting, not provider data or the detailed `/usage` report. The percentage preference covers Codex and Claude plan limits; the countdown preference covers only Codex.
For shared window formatting, see [display templates](../statusline-display.md).

### Percentage

The `codexStatusPercentage` preference accepts `"remaining"` or `"used"` and defaults to `"remaining"`.
It also applies to [Claude plan limits](./anthropic.md) in the statusline.
Choose **Codex and Claude percentage** in the TUI Settings screen, or set:

```json
{
  "codexStatusPercentage": "used"
}
```

With `"used"`, a limit with 70% remaining appears as `30%`; its reset countdown or window label stays unchanged.

### Reset countdown

The `codexStatusResetCountdown` preference accepts a boolean and defaults to `true`.
It replaces window labels with the time remaining until each returned limit resets; expired returned resets show `↻ 0m`.
Turn **Codex reset countdown** Off in the TUI Settings screen, or set:

```json
{
  "codexStatusResetCountdown": false
}
```

The static result is, for example, `codex 5h:59% · wk:61%`.

## Codex Fast mode

Run `/fast` without arguments to toggle Fast for the active supported Codex model, or use **Turn Fast mode on/off** in `/usage`.
The boolean `codexFastMode` preference defaults to Off. Fast requests priority routing and uses more plan allowance.
The `fast` label indicates requested routing, not a measured speedup; actual availability and speed depend on the service.

Fast applies to official `openai-codex-responses` requests at `https://chatgpt.com` when the current account's Codex model directory advertises a `priority` service tier or the legacy `fast` speed tier.
Discovery validates the active OAuth account and caches its model capabilities for five minutes, with background refresh on session and model changes.
`/fast` and `/usage` can refresh capability information before enabling Fast or displaying its controls, while provider request hooks use the account-validated cache and leave directory refresh in the background.

Fast sends `service_tier: "priority"` while enabled and supported, and explicit `service_tier: "default"` otherwise.
The statusline adds `fast` only while the preference is effective, for example `codex fast 59% ↻ 2h30m` with the default reset countdown.
A missing model, incomplete capability information, or first directory failure displays **Unknown** and uses standard routing, with `codex (Fast unknown)` shown when the preference remains enabled.
Temporary network failures reuse successful discovery for the same account, while authentication rejection or malformed directory data invalidates that account's capability information.
The preference can still be turned off while capability information is unknown.
Other providers, APIs, and custom or proxy origins retain their own request payloads.
Model support is intentionally conservative and may require an extension update when Codex adds or removes service tiers.

A toggle affects provider requests whose payload hook starts after the save; a request already sent is unchanged.
Repair or remove an invalid settings file, then run `/reload` before trying the toggle again.
A later-loaded extension can replace the final provider payload; arbitrary third-party payload-rewrite conflicts cannot be prevented.

## Reset authentication

Reset redemption is available only when Codex is the current provider.
Pi's freshly resolved access token must exactly match an OAuth credential from Pi's stored login or a compatible credential source.
`pi-usage` forwards only the bearer authorization and matching `chatgpt-account-id` to the official ChatGPT origin.
API-key credentials, configured-but-not-current Codex accounts, account changes during the flow, and custom/proxy origins fail before mutation.
Backend-provided titles and descriptions are sanitized for terminal display.
Opaque credit and account IDs are never shown or persisted by the extension.

## Redeem a Codex usage reset

For the current OpenAI Codex OAuth account, **Redeem usage limit reset…** checks fresh earned-reset details, lets you choose a reset, and previews its exact effect before confirmation.
**No, go back** is the safe default, and cancellation before confirmation sends no mutation.
Redemption requires the built-in `openai-codex` account, so a [same-origin alias](./README.md#same-origin-alias-providers) of it never offers the action even when its report lists reset credits.

**After confirmation, the reset cannot be cancelled from its progress view**; session replacement or shutdown still aborts owned work.
A transport failure offers **Try again** with the same redemption request ID so the backend can handle an uncertain retry idempotently.
Successful, already-completed, not-needed, and no-credit outcomes are reported separately, then usage and the statusline refresh for the still-current account.
