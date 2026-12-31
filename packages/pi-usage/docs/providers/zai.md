# Z.AI (GLM Coding Plan)

[Provider guides](./README.md) · [Package README](../../README.md)

- Provider ID: `zai` and `zai-coding-cn`
- Semantics: GLM Coding Plan session (default: 5 hours) and weekly quota windows, plus the monthly MCP allowance
- Source: the undocumented `GET {origin}/api/monitor/usage/quota/limit` endpoint also used by Z.AI's official coding plugin, plus the undocumented `GET {origin}/api/biz/subscription/list` plan endpoint
- Allowed origins and [alias model base URLs](./README.md#same-origin-alias-providers):
  - Global (`zai`): `https://api.z.ai` with model base URL `https://api.z.ai/api/coding/paas/v4`
  - China (`zai-coding-cn`): `https://open.bigmodel.cn` with model base URL `https://open.bigmodel.cn/api/coding/paas/v4`
- Displayed data: explicit used and remaining values, reset times, provider-reported per-tool MCP details, and the plan name with its renewal date
- For percentage-only windows, `/usage` and the statusline round the remaining percentage to the nearest integer. For example, `85.5%` used leaves `14.5%` in the API. Both views show `15%`.
- Statusline: publishes remaining plan percentages such as `zai 87% ↻ 2h30m · 76% ↻ 6d`, with static fallback `zai 5h:87% · wk:76%`; monthly MCP details remain available through `/usage`

The monitor endpoint is not a published API contract and may return legacy `TOKENS_LIMIT` or newer `CREDIT_LIMIT` window names.
The extension classifies both forms by the provider's window unit and does not label provider-reported counts as tokens or calls.

For session windows, both views use the duration reported by Z.AI. A positive duration below one minute appears as `<1m` (for example, `<1m window` in `/usage` and `zai <1m:100%` without a countdown).
Durations of at least one minute round to the nearest minute. For example, half an hour appears as `30m` and one and a half hours as `90m`. A missing or unusable session duration defaults to `5h`.

The quota monitor expects a raw API key without a `Bearer` prefix.
The extension removes that prefix from resolved authorization before sending it to the monitor endpoint.
Fingerprinting and redaction keep using the original resolved credential.
Quota errors use fixed English hints for the [documented Z.AI business error codes](https://docs.z.ai/api-reference/api-code), accepting nested `error.code` and the monitor endpoint's top-level `code` as strings or numbers.
An explicit nested code takes precedence; when it is absent, the top-level code is used.
For example, `1113` reports insufficient balance or no resource package, and `1309` reports an expired GLM Coding Plan.
When a failed HTTP response has no business error code, the hint uses its HTTP status; unknown business codes use a generic API failure message.
The monitor's top-level `code: 500` is not a documented business code and is not treated as HTTP 500 or proof that the credential has no Coding Plan.
Error classification never matches or echoes provider `msg` or `error.message` text, which may contain credentials.
Quota errors and missing or malformed quota data show a statusline error hint and pause scheduled checks. For 30 seconds, ordinary checks return the failure without another quota request. To retry immediately, choose **Refresh current usage** in `/usage`.
An accepted Z.AI query failure discards the matching cached report, so the next turn after backoff expires retries instead of restoring stale usage.
If the credential changes during a query for a non-virtual model, the statusline and `/usage` can retry once with the new credential. An API refresh returns `stale-context` instead.

The plan endpoint only contributes the plan name and renewal date. An out-of-range renewal timestamp on a past plan does not hide the active plan. If the active plan has an invalid timestamp, `/usage` omits only the renewal date.
If the endpoint fails or returns no eligible plan, the quota windows remain available and the plan note falls back to the quota response's plan level.
Only the official `api.z.ai` and `open.bigmodel.cn` origins are queried; other origins fail before sending the credential.

After a successful status check, usage refreshes every five minutes while the selected model remains on Z.AI. Monthly MCP details remain in `/usage` rather than the compact status.

## Virtual models

A Pi virtual model registered under `zai` or `zai-coding-cn` can report the configured listing provider's account quota through `/usage`, the statusline, and the read-only usage API.
Pi gives virtual catalog entries an empty model base URL; the extension validates the configured provider origin and any request-time auth origin instead.
A missing, malformed, custom, or wrong-region provider origin remains authentication unavailable, even if an official physical model is also registered.

Virtual quota queries use only the listing provider's resolved credentials.
They do not resolve virtual-model or sibling-model authorization headers, call the router, or change the selected model.
The listing provider need not have a physical sibling model.
`Current` therefore means this configured provider account, not proof of the model or account that the router will dispatch next.
A router can select another provider or a target with different credentials; the extension does not infer or aggregate those accounts.

Live macOS arm64 coverage with a private virtual router remains unverified.
After installing the fix, an account owner can compare `/usage` and the statusline with a physical-model session using the same configured provider account.
