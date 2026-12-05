# Z.AI (GLM Coding Plan)

[Provider guides](./README.md) · [Package README](../../README.md)

- Provider ID: `zai` and `zai-coding-cn`
- Semantics: GLM Coding Plan quota windows—the rolling 5-hour and weekly plan-usage windows plus the monthly MCP allowance
- Source: the undocumented `GET {origin}/api/monitor/usage/quota/limit` endpoint also used by Z.AI's official coding plugin, plus the undocumented `GET {origin}/api/biz/subscription/list` plan endpoint
- Allowed origins: `https://api.z.ai` for `zai`, and `https://open.bigmodel.cn` for `zai-coding-cn`
- Displayed data: explicit used and remaining values, reset times, provider-reported per-tool MCP details, and the plan name with its renewal date
- Percentage-only windows remain percent-based
- Statusline: publishes remaining plan percentages such as `zai 87% ↻ 2h30m · 76% ↻ 6d`, with static fallback `zai 5h:87% · wk:76%`; monthly MCP details remain available through `/usage`

The monitor endpoint is not a published API contract and may return legacy `TOKENS_LIMIT` or newer `CREDIT_LIMIT` window names.
The extension classifies both forms by the provider's window unit and does not label provider-reported counts as tokens or calls.
The quota monitor expects a raw API key without a `Bearer` prefix.
The extension removes that prefix from resolved authorization before sending it to the monitor endpoint.
Fingerprinting and redaction keep using the original resolved credential.
Quota errors use fixed English hints for the [documented Z.AI business error codes](https://docs.z.ai/api-reference/api-code), accepting nested `error.code` and the monitor endpoint's top-level `code` as strings or numbers.
An explicit nested code takes precedence; when it is absent, the top-level code is used.
For example, `1113` reports insufficient balance or no resource package, and `1309` reports an expired GLM Coding Plan.
When a failed HTTP response has no business error code, the hint uses its HTTP status; unknown business codes use a generic API failure message.
The monitor's top-level `code: 500` is not a documented business code and is not treated as HTTP 500 or proof that the credential has no Coding Plan.
Error classification never matches or echoes provider `msg` or `error.message` text, which may contain credentials.
Quota errors and missing or malformed quota data remain query failures with a statusline error hint, a 30-second request backoff, and scheduled retries; they no longer clear the statusline as unsupported.
An accepted Z.AI query failure discards the matching cached report, so the next turn after backoff expires retries instead of restoring stale usage.
The plan endpoint only contributes the plan name and renewal date; when it is unavailable or fails, the quota windows remain reported and the plan note falls back to the quota response's plan level.
Only the official `api.z.ai` and `open.bigmodel.cn` origins are queried; other origins fail before sending the credential.

Statusline usage refreshes every five minutes while the selected model remains on Z.AI. Monthly MCP details remain in `/usage` rather than the compact status.

## Virtual models

A Pi virtual model registered under `zai` or `zai-coding-cn` can report the configured listing provider's account quota through `/usage`, the statusline, and the read-only usage API.
Pi gives virtual catalog entries an empty model base URL; the extension validates the configured provider origin and any request-time auth origin instead.
A missing, malformed, custom, or wrong-region provider origin remains authentication unavailable, even if an official physical model is also registered.

Virtual quota queries use only the listing provider's resolved credentials.
They do not resolve virtual-model or sibling-model authorization headers, call the router, or change the selected model.
The listing provider need not have a physical sibling model.
`Current` therefore means this configured provider account, not proof of the model or account that the router will dispatch next.
A router can select another provider or a target with different credentials; the extension does not infer or aggregate those accounts.

Virtual-model support is verified with synthetic credentials in deterministic Pi runtime tests for TUI, RPC, statusline, and read-only API queries.
Live macOS arm64 coverage with a private virtual router remains unverified.
After installing the fix, an account owner can compare `/usage` and the statusline with a physical-model session using the same configured provider account.

## Same-origin alias providers

A custom provider id whose selected model and provider registration reuse `zai` or `zai-coding-cn`'s official origin (`https://api.z.ai` or `https://open.bigmodel.cn`) reports quota through the matching adapter: `/usage`, the statusline, and the read-only usage API query the adapter's fixed official endpoints while resolving the alias provider's own registration, credentials, and display name.
This covers a second GLM Coding Plan account registered under a different provider id on the same host, so each account's `/usage` entry reports that account's own plan.

All alias conditions must hold, and the query fails closed otherwise: the selected model's base URL origin must be official for the adapter, the provider registration's base URL origin must be official, and any resolved provider auth base URL origin must be official.
A proxy or non-official origin anywhere keeps the custom id unsupported or fails authentication before any request is sent.
The alias never widens credential destinations: the selected account's credential is sent only to the same official origin it was registered for.

Queries resolve the selected provider's own account at all times.
The `/usage` menu's configured-adapter entries continue to resolve each adapter id's own account, so listing `zai-coding-cn` never mixes in the alias account.
While an alias is selected, the configured-provider and all-provider `/usage` views keep the built-in adapter's own account row distinct from the alias row, so both accounts stay viewable side by side.
Each outcome's exported `ProviderUsageState.identityProviderId` carries that account identity: the alias provider id while an alias is selected, otherwise the adapter id.
Reports and cached state stay keyed by the adapter id, and the credential is part of the cache fingerprint, so switching accounts invalidates the previous report and re-queries.
An account registered under both the built-in id and an alias shares one cache entry, and each row keeps its own display name.
Target-enabled adapters resolve target discovery, picker revalidation, and the post-selection refresh with the selected account's own credential, so the picker always lists the selected account's targets.
In the all-provider view, a selected alias of a policy-gated adapter (OpenAI companion usage or Claude extra usage) is revalidated in the final batch with the other gated accounts, after its adapter's built-in account, so a credential change during that batch cannot leave the earlier account's report on screen.
The statusline label keeps the adapter's form (`zai`), while `/usage` titles use the alias provider's display name.
Usage API responses label the report with the requested alias id; internal cache and state keys stay on the adapter id.

Alias support is verified with synthetic credentials in deterministic runtime tests, including anti-pattern pins that registry and credential lookups are keyed by the alias provider id and never silently resolve a different account's credentials.
