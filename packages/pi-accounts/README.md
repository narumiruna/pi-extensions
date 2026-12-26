# 🔐 pi-accounts — Switch Between Provider Accounts

[![npm](https://img.shields.io/npm/v/@narumitw/pi-accounts)](https://www.npmjs.com/package/@narumitw/pi-accounts) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Save and switch named OAuth and API key accounts for Pi's built-in login providers.

> [!WARNING]
> Anthropic currently treats Claude Pro/Max use through third-party harnesses as **extra usage billed per token**, rather than consumption of the normal plan allowance.
> Review your Anthropic billing and extra-usage settings before using a named Anthropic account.

> [!CAUTION]
> Named credentials are stored locally in a private file. API key entry uses visible, unmasked TUI/RPC input; use trusted clients and avoid screen sharing or recording.

## ✨ Features

- Use different accounts in concurrent sessions, or set a startup default for each provider.
- Pin an account name for scripts with `PI_ACCOUNT`.
- Return to Pi's built-in login with `default` without deleting saved accounts.

## 📦 Install

Install persistently:

```bash
pi install npm:@narumitw/pi-accounts
```

`pi-codex-accounts` is deprecated and archived under `deprecated/`.
Do not load both packages because each can refresh the same rotating Codex credential.
Migrate an existing installation with:

```bash
pi uninstall npm:@narumitw/pi-codex-accounts
pi install npm:@narumitw/pi-accounts
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-accounts
```

Try this package locally from the repository root:

```bash
npm --workspace @narumitw/pi-accounts run build
pi -e ./packages/pi-accounts
```

## 🚀 Quick start

Run `/accounts` in TUI or RPC mode.
With Pi 1.6.1 or later, terminals that support program status can show the OAuth dialog as an authentication wait.
Log in to save a named account, then choose **Set default account → provider → account** to use it when starting a new Pi session.
Use **Switch … account** to change only the current session. Choose the reserved name `default` to restore Pi's built-in login.
For a process-local, non-interactive choice, run `PI_ACCOUNT=work pi` or `PI_ACCOUNT=personal pi --print "..."` after saving those accounts.
The name applies to **every supported provider used by that process**; a provider without that name fails closed rather than falling back to another account.

Pi resolves the `enabledModels` scope before account activation. It can still warn that a model has no match when the provider's only credentials are managed by `pi-accounts`.

Switching GitHub Copilot accounts preserves model settings such as prompt cache lifetimes.
Pi Accounts filters decision models separately from chat and image models, even if authentication fails.
If Copilot supplies only a list of decision models, Pi Accounts keeps all chat and image models. An empty list of decision models hides all decision models.

Changing accounts or keys during active work can cancel the run to prevent reuse of the previous account's continuation.

Choose **Add API key account**, select a provider, name the account, and enter its key.
Use a literal key. For externally managed secrets, use Pi's `auth.json`, environment variables, or `!command` instead.
Legacy OpenAI Codex (`openai-codex`) is OAuth-only. Its accounts are separate from OpenAI (`openai`).

Before removing an account, switch other sessions using it to another account or `default`. Otherwise, those sessions will block requests for the affected provider.

## 🧩 Pi Subagents

Select an account with `/accounts` or `PI_ACCOUNT`, then use `subagent_spawn` as usual. Do not put account details in the task or attach Pi Accounts to the child.
Upgrade both packages together. Account inheritance is not available in `pi-accounts` 0.54.16 or `pi-subagents` 4.3.5.

Pi Accounts verifies the parent session's selection for the **child's provider**, which can differ from the parent's provider.
Once admitted, even a queued job keeps that account. Switching the parent or changing a startup default does not redirect the job.

The parent handles OAuth refresh for the job. Cancelling the job or reaching its timeout does not stop a refresh that the parent has accepted.
A normal OAuth refresh keeps the job's binding. Removing the account, logging in again, or overwriting its key invalidates the binding, even if you reuse the name or key.
The child stops at the next check rather than using the replacement or Pi's built-in login. This does not cancel a request already in flight.
Cancel affected jobs, verify the account in the parent, and start new jobs.

## ⚙️ Settings

Choose **Pi built-in login** in **Set default account** to clear a provider's startup default.
Defaults are user-wide. The existing `providers.<provider-id>.active` setting in `pi-accounts.json` needs no migration.

New sessions, including forks and clones, start from these defaults. Resuming a session restores its own selection instead.
`PI_ACCOUNT` overrides both choices and prevents interactive switching. Unset it and restart Pi to restore the saved selection.
If the override masked an invalid session selection, use `/accounts` after restarting to repair it.

Sessions predating session-local selection support snapshot the current default once because their historical choice cannot be inferred.
If a manually configured default names a missing account, affected sessions fail closed until you choose an available account or Pi's built-in login.

## 🔌 Extension account protocols

Trusted extensions can use `pi.events` without reading the credential file.
Topology and activation replies contain identifiers, but the separate OAuth credential offer **contains secrets**.
Match its token and provider metadata against freshly resolved runtime authentication before use.

- [Named Account Protocols v1](./docs/api/accounts-v1.md): account topology, activation, and selection notifications.
- [Child Account Binding v1](./docs/api/child-binding-v1.md): verify a subagent's chat account without forwarding credentials.
- [OAuth Credential Readiness v1](./docs/api/oauth-credential-readiness-v1.md): wait for session-owned authentication sync.
- [OAuth Credential Source v1](./docs/api/oauth-credential-source-v1.md): collect and verify credential offers.

Pi Accounts rejects `accounts:activation:v1` requests while `PI_ACCOUNT` is set. Otherwise, activation affects the session, not the user-wide default. It can persist a selection even if authentication later fails or the requester cancels, leaving the provider blocked.
Consumers must bound their wait: a missing reply or timeout is not proof that activation
did not happen, and dependent work must not proceed without confirmation.

## 🔒 Security and privacy

Pi extensions can read user files and process memory. Install only trusted extensions; `pi.events` is not a security boundary.
Account selections in Pi session files contain provider IDs and account names, not credentials.

A rejected activation request can leave the previous account active. If Pi Accounts cannot authenticate the selected account, it blocks requests for that provider instead of using another credential.
A conflicting authentication header can block the provider even on a model you have not selected. Remove the conflicting header or choose `default` in `/accounts`.
If a session's saved selections are malformed, use `/accounts` to recover. Other providers whose selections cannot be trusted revert to Pi's built-in login.

If a Meta identity session expires, log in to the named account again.
If the Radius gateway was unavailable during shutdown, use Pi's next catalog refresh to recover.

## 🗄️ Storage and migration

The canonical file is:

```text
~/.pi/agent/pi-accounts.json
```

When `PI_CODING_AGENT_DIR` is set, the file is stored at `$PI_CODING_AGENT_DIR/pi-accounts.json` instead.
Keep the canonical, legacy, temporary, and recovery credential files out of Git, sync selections, and exports.

Each new or replaced account gets a fresh, non-secret `bindingId`. When a job first needs a legacy record without an ID, Pi Accounts verifies it under the file lock before adding one.
Do not edit or copy IDs, restore old records over rotated OAuth tokens, or run older writers against the same file.

If `pi-accounts.json` is absent, the extension imports the accounts and active name from `pi-codex-accounts.json` into `openai-codex` and retains the legacy file for rollback.
The retained legacy refresh token may become stale after `pi-accounts` rotates it, so rollback can require a new Codex login.
Older releases reject files that contain provider sections added later.
Before downgrading, stop all processes sharing the file, including subagents. Back up the latest file and check compatibility on an isolated copy.
Remove provider sections the older release does not support (including `meta` and `openai`) from that copy.
Releases without API key profiles also reject accounts with `type: "api_key"`; remove those accounts and any defaults referring to them from the downgrade copy.

### Rollback

1. Switch managed providers to `default` and stop Pi sessions using `pi-accounts`.
2. Remove `pi-accounts` from the Pi package configuration.
3. Reinstall the deprecated `@narumitw/pi-codex-accounts` package only if necessary.
4. Reauthenticate Codex if the retained legacy refresh token was rotated.

`pi-accounts` releases that predate session selections ignore those entries and return to the retained provider-level compatibility default.
Select the desired account again after rollback because switches made by this version did not update that global default.

## 🚧 Limitations

- Named profiles are not intended for automatic account rotation or quota evasion.
- Live OAuth login and model requests depend on provider service availability and account entitlement.

## 🔎 Keywords

Pi extension, Pi coding agent, OAuth accounts, API key profiles, OpenAI, Meta, Muse, OpenAI Codex, ChatGPT Plus, ChatGPT Pro, Anthropic, Claude Pro, Claude Max, GitHub Copilot, GitHub Enterprise, Kimi For Coding, Kimi Code, OpenRouter, Radius, xAI, Grok, SuperGrok, X Premium, account switching.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
