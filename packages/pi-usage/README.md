# 📊 pi-usage — Check Provider Usage, API Balance, and Codex Fast Mode

[![npm](https://img.shields.io/npm/v/@narumitw/pi-usage)](https://www.npmjs.com/package/@narumitw/pi-usage) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Check provider usage, limits, reset times, and API balances from Pi.

## ✨ Features

- Compare configured providers without treating subscription allowances, API balances, and spending as interchangeable.
- Track usage for the active account in the statusline. Run `/usage` to see account details when the provider supplies them.
- Inspect [Codex usage history](./docs/providers/openai-codex.md#usage-history) by period, day or model, and manage Fast mode and eligible usage resets.

## 📦 Install

Requires Pi 0.81.0 or newer to validate the effective base URL for resolved provider auth before sending credentials to an official usage endpoint.
The v1 credential-source timing was tested on Pi 0.84.3. Do not assume the same timing on other runtimes.

Like every Pi extension, this package runs with Pi's process permissions.
Review [Security and privacy](#-security-and-privacy) before installation.

```bash
pi install npm:@narumitw/pi-usage
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-usage
```

Build and try this package locally from the repository root:

```bash
npm --workspace @narumitw/pi-usage run build
pi -e ./packages/pi-usage
```

## 🚀 Quick start

Run `/usage` in TUI or RPC mode to inspect the active provider, refresh its usage, or choose another configured provider.

See the [provider guides](./docs/providers/README.md) for supported providers, login requirements, reported data, and provider-specific setup.

## 💬 Commands

Use **View all configured providers…** in `/usage` to compare providers. If a billing target needs selection, open that provider individually.

For a current `openai-codex` account, choose **Usage history** in `/usage` for plan limits, daily trends, credits and activity. Reports depend on the account's plan. This experimental feature uses undocumented ChatGPT endpoints only when you open history and select reports. It does not add background requests.

Run `/fast` to toggle Fast mode for the active supported Codex model.
Fast mode uses more plan allowance; see [Codex Fast mode](./docs/providers/openai-codex.md#codex-fast-mode) for eligibility and when changes apply.
Codex reset redemption requires a freshly matched current OAuth account and explicit confirmation; **after confirmation, its progress view cannot cancel the reset**.
Read the [target selection guide](./docs/operations.md#choose-a-provider-target) and [Codex reset guide](./docs/providers/openai-codex.md#redeem-a-codex-usage-reset) for cancellation and safe retry behavior.

<a id="-settings"></a>

## ⚙️ Settings

In TUI mode, choose **Settings** in `/usage` to edit provider preferences. In RPC mode, use **Settings** to find the file to edit manually.

Preferences are user-wide, normally in `~/.pi/agent/pi-usage.json`.
The menu saves changes immediately. Invalid settings block saves. After manual edits or repairs, run `/reload`.
Avoid editing settings in multiple Pi processes at once: saves are not locked across processes.

**Experimental features:**

- [Claude plan limits and extra usage](./docs/providers/anthropic.md#setup-and-settings) use an undocumented OAuth endpoint. Plan limits are On by default. Extra-usage parsing is based on one user-reported Enterprise response; five-hour and weekly plan windows are based on one Pro response. Max coverage and provider-disabled response shapes remain unverified.
- [OpenAI companion usage](./docs/providers/openai.md#companion-setup-and-settings) uses undocumented ChatGPT endpoints. Enable it only when both logins use the **same account and workspace**; the extension cannot prove this identity match. App numerical agreement and broader live coverage remain unverified.

See [Codex settings](./docs/providers/openai-codex.md#statusline-settings) for percentage and reset-countdown preferences.
To customize quota formatting, edit `statuslineDisplay` manually using the [display template reference](./docs/statusline-display.md).

Choose billing targets in `/usage`, not **Settings**. The file stores target IDs under `selectedTargets`.
See [target selection](./docs/operations.md#choose-a-provider-target) and [Fireworks migration](./docs/providers/fireworks.md#account-selection-and-migration) for selection and legacy-field behavior.

## 🧭 Current and configured accounts

`Current` identifies the provider and credential used by Pi's selected model.
For [Z.AI virtual selections](./docs/providers/zai.md#virtual-models), it identifies the configured listing provider's account, not the router's dispatched account.
`Configured` identifies runtime auth for another supported provider, not an active provider.

[Antigravity](./docs/providers/antigravity.md) requires `agy` 1.5.22 or later. Its report is for the CLI login. Pi cannot verify that it matches your model's account.

If the statusline shows a query or authentication error, Pi Usage pauses scheduled checks for the current provider.
A new turn, model or account selection, or `/usage` can trigger another check. To retry immediately, choose **Refresh current usage** in `/usage`.
A successful status check restores the five-minute schedule.

Validated usage reports are cached for five minutes in memory and on disk under `~/.pi/agent/cache/usage` (overridable via `PI_USAGE_CACHE_DIR`, otherwise respecting `PI_CODING_AGENT_DIR`), so restarts and concurrent sessions reuse fresh data without immediate duplicate requests.
Choosing **Refresh current usage** bypasses the cache and updates it with a live query. Antigravity CLI reports are never cached on disk.

For statusline examples and availability, see the [provider guides](./docs/providers/README.md).

## 🔒 Security and privacy

Direct HTTP usage requests require credentials that match Pi's runtime authentication. Credentials for custom origins are not forwarded to other origins.
See the [same-origin alias requirements](./docs/providers/README.md#same-origin-alias-providers) before configuring an alias.

Disk cache entries under `~/.pi/agent/cache/usage` are stored per provider with `0600` file permissions and keyed by an HMAC-SHA256 digest of the active credential, origin, target, and policy using a local `.salt` file. Raw credentials and response bodies are never written to disk, and symlinked or malformed cache files fail closed.

Native OpenAI tokens are never forwarded to ChatGPT backend endpoints; optional companion requests use only the independently validated Codex login.
See the [provider guides](./docs/providers/README.md) for provider-specific credential and destination boundaries.

Pi extensions run with the user's process privileges, so the shared event bus is not a security boundary between installed extensions.
Install only trusted extensions because they can read user files and process memory.

## 🚧 Limitations

- Providers may delay reports or omit a safe human-readable account identity.
- Pi does not provide immediate account-change events. After changing logins, run `/usage` to check the new account.
- Another later-loaded extension can replace the final provider payload, so arbitrary third-party payload-rewrite conflicts cannot be prevented.

## Read-only extension API

To query reports from another extension, use the [read-only usage API v1](./docs/api/usage-v1.md) with `refresh: true`.
Cache-only queries return `cache-miss` because verifying the active account can require network access.

## 🔎 Keywords

Pi extension, provider usage, Claude extra usage, Anthropic OAuth, Codex usage, subscription limits, reset times, API balances, spending, Codex Fast mode.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
