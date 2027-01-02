# @narumitw/pi-accounts

## 0.55.2

### Patch Changes

- [#2461](https://github.com/narumiruna/pi-extensions/pull/2461) [`3c37005`](https://github.com/narumiruna/pi-extensions/commit/3c370058d1597e143a991e174b3ff8cd4699c447) Thanks [@chenwei791129](https://github.com/chenwei791129)! - Skip redundant permission changes when reading account files already set to 0600 so they remain readable in sandboxes that deny chmod.

## 0.55.1

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.55.0

### Minor Changes

- [#2397](https://github.com/narumiruna/pi-extensions/pull/2397) [`82eb3d1`](https://github.com/narumiruna/pi-extensions/commit/82eb3d1d33cdd8cda9d6f6a5fce530ad783403cc) Thanks [@narumiruna](https://github.com/narumiruna)! - Bind each subagent's chat requests to the verified Pi Accounts selection for its provider at spawn time. Parent switches and normal OAuth refresh do not redirect the job. Removing or replacing the account blocks the next request instead of switching logins. Upgrade both packages to use this feature.

## 0.54.16

### Patch Changes

- [#2371](https://github.com/narumiruna/pi-extensions/pull/2371) [`7782204`](https://github.com/narumiruna/pi-extensions/commit/778220434c9698248a5f70a0a3065bca3b9043ca) Thanks [@narumiruna](https://github.com/narumiruna)! - When GitHub Copilot supplies only `availableClassifierModelIds`, filter decision models and keep all chat and image models.

- [#2368](https://github.com/narumiruna/pi-extensions/pull/2368) [`965291d`](https://github.com/narumiruna/pi-extensions/commit/965291d8cb77e96964c3b52c7714daffd43e60eb) Thanks [@ifnidbi](https://github.com/ifnidbi)! - Keep provider model definitions intact when a pi-accounts account activates its runtime provider overlay. The overlay now reads chat, image and decision (classifier) models from the registry and keeps every field, so `promptCache`, `inputLimits`, `samplingParams`, `samplingParamsByThinkingLevel`, `rank` and `label` survive and the account's decision models stay available. Decision models are filtered by the credential's `availableClassifierModelIds` when it is present, as Pi's built-in GitHub Copilot provider does.

## 0.54.15

### Patch Changes

- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.54.14

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.54.13

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.54.12

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.54.11

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.54.10

### Patch Changes

- d83111c: Report OAuth dialogs as authentication waits in terminals that support Pi program status.

## 0.54.9

### Patch Changes

- b515c89: Wait for the selected model's managed credential before the first prompt in print, JSON, RPC, and headless SDK sessions. Keep TUI startup and unrelated provider activation nonblocking.

## 0.54.8

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.54.7

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.54.6

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.54.5

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.54.4

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.54.3

### Patch Changes

- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.54.2

### Patch Changes

- 9629149: Clear Pi session resources when a built-in provider's applied account identity changes, including Anthropic message threads and opt-in compatible gateways. Defer cleanup to an idle or pre-request boundary, cancel active work when authentication changes too late for that boundary, and preserve continuation state for unchanged authentication.

## 0.54.1

### Patch Changes

- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 0.54.0

### Minor Changes

- 5442c02: Notify current-session usage consumers when an account selection is committed so status lines can refresh without waiting for the next turn. Wait for each provider's pending account activation before resolving usage authentication, including OpenRouter, Kimi, and legacy Codex.

## 0.53.3

### Patch Changes

- 14c86c5: Hide providers without saved accounts from the default account menu.

## 0.53.2

### Patch Changes

- f8b1ca9: Retry provider OAuth lookups after a failed load instead of caching the rejection until restart. Keep current-call failures, concurrent lookup sharing, and successful lookup caching unchanged.

## 0.53.1

### Patch Changes

- 2a339f6: Fix OpenAI account login failing with "Sign in with ChatGPT requires a device ID (UUID) for this installation". Pass Pi's stable installation device ID to provider login flows, as Pi's `/login` does, in TUI and RPC modes.

## 0.53.0

### Minor Changes

- 1a81acc: Support OpenAI and Meta OAuth accounts alongside all existing built-in login providers. Add named API key profiles for supported providers with native API key authentication, preserving session-local selection, private credential storage, and fail-closed activation. API key entry uses visible native TUI/RPC input. Verify effective model authentication and fail closed when configured headers would select a different account, without rewriting user configuration.
- 629be1d: Add versioned `pi.events` protocols for read-only named-account topology discovery and explicit session-scoped OAuth or API-key account activation. Return credential-free typed outcomes, preserve session isolation and stale-activation safety, and support restoring Pi's built-in authentication without introducing automatic rotation or routing policy.
- 40bf607: Allow `PI_ACCOUNT=<name>` to select the named account for every supported provider in the current Pi process without changing saved defaults or session selections. Missing or invalid names fail closed instead of falling back to another account.

### Patch Changes

- 2537959: Wait for queued credential writes before replying to account topology and activation requests, preserve activation results across routine same-account syncs while honoring consumer cancellation, verify effective authentication for every available model, and classify credential read and resolved auth conflicts with specific error codes.

## 0.52.2

### Patch Changes

- 751a296: Start Pi sessions without waiting for account-file locks or provider activation, while preserving fail-closed authentication by gating each provider's first use, allowing compatible usage queries to await pending activation, and cancelling stale startup work.
- Updated dependencies [e6db042]
  - @narumitw/pi-tui-kit@0.65.1

## 0.52.1

### Patch Changes

- 8abd5b7: Keep generated extension runtime graphs inside Pi's Jiti-loaded TypeScript path to avoid duplicate peer-runtime evaluation during startup. Add measured generated runtimes for Context Management, Herdr, and TypeSafe Search.

## 0.52.0

### Minor Changes

- da8b65e: Add a Set default account picker to `/accounts` for each provider. New sessions use the saved default, while current, resumed, and reloaded sessions retain their own account selections. Preserve unknown settings fields during saves and order asynchronous reads after queued writes.

## 0.51.0

### Minor Changes

- f6b3000: Keep OAuth account selections local to each Pi session and restore them after resume or reload.

## 0.50.0

### Minor Changes

- ae12c77: Add named OAuth account management for xAI, Kimi For Coding, OpenRouter, and Radius.

## 0.49.11

### Patch Changes

- Updated dependencies [40182e5]
  - @narumitw/pi-tui-kit@0.59.0

## 0.49.10

### Patch Changes

- 42e8940: Allow current-account consumers to verify named OAuth credentials through a process-local protocol, including GitHub Copilot usage and OpenAI Codex reset flows.

## 0.49.9

### Patch Changes

- 71125e0: Pass a lifecycle-cancellable signal to provider-owned OAuth refresh so expiring account credentials refresh correctly with Pi 0.84.x.
- Updated dependencies [78276b0]
- Updated dependencies [dc9802e]
  - @narumitw/pi-tui-kit@0.58.1

## 0.49.8

### Patch Changes

- dc4f90e: Load each extension from a generated source-mapped Jiti runtime while preserving first-use feature boundaries.

## 0.49.7

### Patch Changes

- 25aa27e: Use Pi's native login dialog and selector for provider OAuth steps in TUI mode while preserving standard extension UI requests in RPC mode.

## 0.49.6

### Patch Changes

- d3242d6: Pass the account menu's abort signal to provider-owned OAuth login so interactive GitHub Copilot and other provider logins do not fail while Pi is idle and stop safely when their session closes.
