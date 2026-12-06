# Provider guides

[Back to package README](../../README.md)

Use these guides for provider-specific setup, credentials, endpoints, reported data, statusline behavior, limitations, and available contract evidence.
A subscription allowance, current balance, and rated spend are not interchangeable. Currencies and billing targets remain separate.

| Provider | Reported data |
| --- | --- |
| [Anthropic (Claude subscription OAuth)](./anthropic.md) | Opt-in extra-usage spend, monthly limit, and remaining allowance |
| [OpenAI (native ChatGPT OAuth)](./openai.md) | Authentication status by default; optional companion-sourced plan percentages and plan/app resets |
| [OpenAI Codex (legacy)](./openai-codex.md) | Subscription windows, credits, resets, model buckets, Fast mode, and reset redemption |
| [Kimi For Coding](./kimi-coding.md) | Plan request windows and a separate booster wallet |
| [Moonshot AI Global/China](./moonshotai.md) | Current API balance in USD/CNY |
| [MiniMax Global/China](./minimax.md) | Token Plan windows or pay-as-you-go API balance |
| [GitHub Copilot](./github-copilot.md) | AI credits, premium requests, or Free-plan chat allowance |
| [OpenRouter](./openrouter.md) | Per-key credit limits and spending windows |
| [DeepSeek](./deepseek.md) | Exact current CNY and USD API balances |
| [Fireworks](./fireworks.md) | Rated trailing 30-day spend for one selected account |
| [Vercel AI Gateway](./vercel-ai-gateway.md) | Team credit balance and lifetime spend |
| [Baseten](./baseten.md) | Organization-wide trailing 30-day Model APIs spend after credits |
| [OpenCode Go](./opencode-go.md) | Rolling, weekly, and monthly plan windows |
| [Command Code](./command-code.md) | Billing-period plan credits and rolling 5-hour/weekly spending caps |
| [Mistral](./mistral.md) | Monthly Vibe Code and API allowance percentages, plan, and pay-as-you-go |
| [xAI](./xai.md) | OAuth subscription allowance and credits; explicit menu queries only |
| [Z.AI](./zai.md) | Coding Plan quota windows, MCP allowance, plan name, and renewal date |

## Same-origin alias providers

A same-origin alias is a custom Pi provider ID that uses a supported usage adapter's official HTTPS origin. Use an alias to add another account without replacing the built-in account.

- Requests that use the alias credential go only to the official HTTPS origin (scheme, host, and port) shared by the selected model and provider registration. Any base URL returned by authentication must match that origin. These requests do not follow redirects.
  - GitHub Copilot and xAI support only their built-in IDs. For MiniMax China, `api.minimax.cn` is available with the built-in ID, not with an alias.
  - [Native OpenAI aliases](./openai.md) on `api.openai.com` can show local plan status. Optional companion requests go to `chatgpt.com` with the built-in Codex credential, not the alias credential.
- Select a model from the alias to see that account in `/usage`, the statusline where supported, and the read-only usage API. The configured-provider and all-provider views show the built-in account separately. An exact built-in provider ID always selects its own adapter.
  - Refreshes, cached reports, and saved billing targets belong to the provider ID. Refreshing a built-in account does not replace its alias's report, even when both IDs use the same credential. Selecting an alias does not cancel a refresh of the built-in account that starts after the selection.
  - A credential change invalidates the affected report when the service detects it. A statusline refresh can retry once if it detects a credential change during the request. The menu and statusline check the alias registration and last observed account before showing figures. If the menu rejects an alias observation, it clears a status that used that observation. If a credential is missing, the menu and statusline show the authentication problem even if the alias has a saved billing target.
  - The target picker lists targets for the account and saves the choice under that provider ID in `selectedTargets`. After a target change is saved, the menu and statusline clear figures for the old target. This also applies if a concurrent status refresh displayed the old target or if you cancel the post-save refresh.
  - The all-provider view omits figures for a current alias if its registration changes after the report was checked. For OpenAI companion usage and Claude extra usage, the view also confirms both accounts before showing the results. A failed confirmation or an account change detected by another refresh omits only the affected figures. Pi does not expose a credential revision, so a silent credential change after the last auth read cannot be detected until the next read. If you cancel the last check, the view does not update.
- The statusline uses the adapter label and the selected model's quota group. `/usage` titles use the alias display name.
  - In internal usage state, `ProviderUsageState.identityProviderId` identifies the account. Reports use the adapter ID for endpoint selection and formatting.
  - API responses use the requested provider ID. Cache change events use the provider ID of the affected account.

Tests use synthetic credentials to verify that alias lookups use the alias provider ID, not another account's ID.

### Example: a second account

This example uses the fictional provider `example-cloud` and the placeholder URL `https://api.example.com/v1`. It is not a working configuration. For setup, use a supported provider and its official model base URL.

1. Keep the first account on the built-in `example-cloud` provider ID.
2. Register `example-cloud-team` as a custom provider in Pi. Use a `baseUrl` on the same official HTTPS origin and configure the second account's credential for this alias.
3. Select a model from `example-cloud-team` with `/model`, then run `/usage`. The current report shows the second account. The built-in provider entry still shows the first account.

## Shared references

See the package README for [current and configured accounts](../../README.md#-current-and-configured-accounts), [settings](../../README.md#-settings), and [security and privacy](../../README.md#-security-and-privacy).
[Target selection](../operations.md#choose-a-provider-target) applies when a provider exposes several billing targets.
[Display templates](../statusline-display.md) describe shared quota formatting and countdown behavior.
