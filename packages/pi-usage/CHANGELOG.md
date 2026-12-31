# @narumitw/pi-usage

## 0.75.0

### Minor Changes

- [#2453](https://github.com/narumiruna/pi-extensions/pull/2453) [`0bd2921`](https://github.com/narumiruna/pi-extensions/commit/0bd29217c9a3f644d0163200bcb75a1a319b3f6f) Thanks [@narumiruna](https://github.com/narumiruna)! - Add usage quota support for the built-in `google-ai-ultra` OAuth provider, including statusline countdowns and per-model usage breakdown in `/usage`.

- [#2431](https://github.com/narumiruna/pi-extensions/pull/2431) [`be0f647`](https://github.com/narumiruna/pi-extensions/commit/be0f647a574a794b495bd145cee4a9c9412128bd) Thanks [@chenwei791129](https://github.com/chenwei791129)! - Show Claude five-hour and weekly plan limits for Claude subscription logins. `/usage` lists both windows with reset times, and the statusline mirrors Codex, for example `claude 85% ↻ 2h53m · 98% ↻ 4d4h`. The new `claudePlanLimits` setting is On by default, so pi-usage now calls Anthropic's undocumented usage endpoint for these logins. Set it to `false` and leave `anthropicExtraUsage` Off to stop these requests. Existing files with `"anthropicExtraUsage": false` and no `claudePlanLimits` stay Off. The new `claudeStatusPercentage` and `claudeStatusResetCountdown` settings work like their Codex counterparts. `anthropicExtraUsage` still controls only extra-usage spending and stays Off by default; when both are On, the statusline shows plan limits if the account has them.

- [#2448](https://github.com/narumiruna/pi-extensions/pull/2448) [`9e04c77`](https://github.com/narumiruna/pi-extensions/commit/9e04c771e791e1c34938109fc2a8393e2ecfffd6) Thanks [@chenwei791129](https://github.com/chenwei791129)! - Share usage reports between Pi processes to avoid duplicate requests and 429 errors. Except for Antigravity and native OpenAI without a companion login, reports are reused for five minutes from `pi-usage.cache.json`, next to `pi-usage.json`, also after a restart. When several processes need the same report, one sends the request and the others wait for it. After a 429, automatic checks for that account stop in every process until the provider's `Retry-After` time, or for five minutes if there is none. **Refresh current usage** still ignores earlier reports.

### Patch Changes

- [#2452](https://github.com/narumiruna/pi-extensions/pull/2452) [`cdb0440`](https://github.com/narumiruna/pi-extensions/commit/cdb0440fd665edf3fb04e810ad4892d2cd85030d) Thanks [@narumiruna](https://github.com/narumiruna)! - Keep shared usage reports current across Codex resets, account changes, and menu visits. Ignore malformed entries, keep known credentials out of reports on disk, and honor rate limits across Claude settings and optional usage requests.
- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.74.0

### Minor Changes

- [#2428](https://github.com/narumiruna/pi-extensions/pull/2428) [`4c1f080`](https://github.com/narumiruna/pi-extensions/commit/4c1f0808c47d8f2d9a54a22ed53b2c44f0c167a4) Thanks [@narumiruna](https://github.com/narumiruna)! - Use `agy usage --json` for Antigravity quota checks to avoid interactive sign-in. Antigravity now requires CLI 1.5.22 or later.
  
  For all providers, pause scheduled statusline checks after a query or authentication error. A successful check restores the five-minute schedule. To retry immediately, choose **Refresh current usage** in `/usage`.

## 0.73.0

### Minor Changes

- [#2396](https://github.com/narumiruna/pi-extensions/pull/2396) [`518c62f`](https://github.com/narumiruna/pi-extensions/commit/518c62f2aa7ad0de073fd6b394192ea25bd94c61) Thanks [@narumiruna](https://github.com/narumiruna)! - Show Antigravity five-hour and weekly quotas and resets by model pool in `/usage` and the statusline. Query the current `agy` CLI login without reusing earlier reports. If you used `antigravity` as a same-origin alias, rename it and verify the account and billing target before upgrading. For a nonstandard CLI location or Windows, set `AGY_BIN` to the absolute path of a trusted executable.

## 0.72.1

### Patch Changes

- [#2383](https://github.com/narumiruna/pi-extensions/pull/2383) [`cabdf09`](https://github.com/narumiruna/pi-extensions/commit/cabdf098c0ed3ac21f61016a2e56575bc8dbf295) Thanks [@narumiruna](https://github.com/narumiruna)! - Share terminal sequence handling between the single-line and document sanitizers in TUI Kit. Reuse the same object check across matching Usage providers without changing how they interpret responses.
- Updated dependencies [[`f830362`](https://github.com/narumiruna/pi-extensions/commit/f830362deb079215b7b76ec9835ff57c738f9119), [`cabdf09`](https://github.com/narumiruna/pi-extensions/commit/cabdf098c0ed3ac21f61016a2e56575bc8dbf295)]:
  - @narumitw/pi-tui-kit@0.80.1

## 0.72.0

### Minor Changes

- [#2341](https://github.com/narumiruna/pi-extensions/pull/2341) [`33d5174`](https://github.com/narumiruna/pi-extensions/commit/33d51746e1ceaaaba983b3af6408687153cac1ca) Thanks [@narumiruna](https://github.com/narumiruna)! - Add on-demand usage history for the active Codex OAuth account in the `/usage` menu. Inspect seven-day plan limits, daily usage and credits, activity, and eligible workspace reports without adding background requests.

### Patch Changes

- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.71.5

### Patch Changes

- [#2328](https://github.com/narumiruna/pi-extensions/pull/2328) [`a33ac5b`](https://github.com/narumiruna/pi-extensions/commit/a33ac5b52a3915f175a56ddd73acfbcc689c77e8) Thanks [@narumiruna](https://github.com/narumiruna)! - Match Z.AI remaining percentages and short window labels in `/usage` and the statusline. Keep the active plan and quota when a renewal timestamp is out of range.

## 0.71.4

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.71.3

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.71.2

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.71.1

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.71.0

### Minor Changes

- 45ac2a6: Report usage for selected custom provider IDs when the model, registration, and usage endpoints share an official HTTPS origin. Each alias uses its own credentials, display name, saved billing target, and refresh state without changing the built-in account.

## 0.70.6

### Patch Changes

- a866a08: Allow `/usage` for `minimax-cn` models configured with the official `https://api.minimax.cn` origin. Keep the existing China usage endpoint and support for `https://api.minimaxi.com`.

## 0.70.5

### Patch Changes

- d6aee2c: Accept `limit_7d` as the weekly ratio key in Kimi For Coding usage responses. Authenticated live responses now report the weekly ratio row as `usages.limit_7d` next to `limit_5h`; previously only `limit_week` was recognized, so a ratio-only weekly window would have been dropped. `limit_week` keeps precedence when both keys are present, and explicit count-based weekly windows still take precedence over either ratio key.
- c81b0a0: Ignore a malformed `limit_7d` row when Kimi For Coding already reports a valid `limit_week` ratio. This prevents an unavailable-window note for a weekly quota that is displayed.

## 0.70.4

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.70.3

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.70.2

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.70.1

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.70.0

### Minor Changes

- 852901d: Add Mistral usage reporting. See your plan, pay-as-you-go status, and monthly Vibe Code and API allowances in `/usage`. The statusline shows remaining allowances when available, or the plan name otherwise.

## 0.69.4

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.69.3

### Patch Changes

- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.69.2

### Patch Changes

- 54f2700: Preserve fullscreen viewport capture through custom list wrappers so default and configured paging keys reach the focused list. Keep native transcript search, unrelated overlays, free-text modes, paste, and hard cancellation unchanged. Filter Kit key hints according to each screen's capture policy.
  
  Update Recall and File Context to the current Kit dependency range. The selected consumer releases require the fixed Kit patch through Changesets dependency-floor updates.
- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 0.69.1

### Patch Changes

- df48d11: Report the configured provider account's quota for virtual Z.AI and Z.AI Coding CN selections. Validate official provider and resolved-auth origins without resolving virtual-model credentials or executing the router, while preserving physical-model checks.

## 0.69.0

### Minor Changes

- cadce38: Add experimental, default-off Claude extra-usage reporting for matched Anthropic OAuth logins. Show monthly spend, limit, and remaining allowance in `/usage` and the active-provider statusline, with guarded authentication, cancellation, and immediate opt-out.

## 0.68.4

### Patch Changes

- Updated dependencies [a21d39b]
- Updated dependencies [f68aa54]
- Updated dependencies [b062d21]
  - @narumitw/pi-tui-kit@0.68.0

## 0.68.3

### Patch Changes

- 5442c02: Notify current-session usage consumers when an account selection is committed so status lines can refresh without waiting for the next turn. Wait for each provider's pending account activation before resolving usage authentication, including OpenRouter, Kimi, and legacy Codex.

## 0.68.2

### Patch Changes

- Updated dependencies [57eeae7]
  - @narumitw/pi-tui-kit@0.67.0

## 0.68.1

### Patch Changes

- 168248c: Reuse published TUI Kit frame metadata, masked input, configured-key syntax, and interaction ownership while retaining extension-owned settings and cancellation policy. Keep malformed Ticker key strings from suppressing valid reorder shortcuts, and drain Usage settings saves after cancellation.

## 0.68.0

### Minor Changes

- 74cc35f: Add the read-only `usage:query:v1`, `usage:capabilities:v1`, and `usage:changed:v1` event protocols for other Pi extensions. Refresh requests preserve authentication policy, cancellation, failure backoff, and session ownership without changing UI or model context. API refreshes wait for active status and menu reads instead of interrupting those presentation flows. Cache-only reads conservatively return `cache-miss` because Pi cannot prove effective auth identity without potentially doing network work. Document protocol timestamps in milliseconds and include a bounded consumer example.

## 0.67.0

### Minor Changes

- 1cd8b94: Make native OpenAI companion usage default to Off. Enable **Use Codex login for OpenAI usage** in `/usage` Settings only when both logins use the same ChatGPT account and workspace. The extension cannot verify that identity match.
  
  The new `openaiUseCodexUsage` boolean defaults to `false`, including after upgrade. Historical `openaiCompanionUsage` values do not opt in. Native OpenAI shows authentication status and a usage-settings link until explicitly enabled; independent Codex usage, Fast mode, and reset redemption are unchanged.
  
  Disabling cancels pending companion queries and auth waits, invalidates native quota caches, and prevents late results from restoring old reports or status. A successful save restores the active session status refresh even if the Settings screen closes or becomes stale during publication. This does not add reverse fallback or change Pi-owned OAuth renewal. Companion endpoints remain experimental and undocumented.

## 0.66.0

### Minor Changes

- 3b21c1e: Add optional quota statusline display templates with validated placeholders, custom separators, and unchanged provider values and default output.

## 0.65.1

### Patch Changes

- d5e3772: Add automatic reset countdowns for Kimi, MiniMax Token Plan Global/China, Z.AI Global/China, Command Code, OpenCode Go, and finite GitHub Copilot quotas. Preserve the existing window separators, countdown spacing, quota semantics, and counts. Repaint displayed eligible countdowns locally each minute without extra provider requests, and retain static fallback for missing, invalid, or expired resets. Codex settings and ChatGPT companion behavior are unchanged.
- 506f8c0: Separate quota windows with ` · ` and show static window labels before their values in Codex, Command Code, Kimi, MiniMax Token Plan, Z.AI, and OpenCode Go statuslines. Preserve countdown spacing and values, with no separator for a single window. ChatGPT companion formatting is unchanged.

## 0.65.0

### Minor Changes

- 13277d6: Discover Codex Fast eligibility from the active account's model directory instead of a model-name allowlist, with account-isolated caching and explicit unknown capability handling. Keep `/usage` discovery cancellable and reject unsupported modes before authentication or network I/O.

## 0.64.3

### Patch Changes

- d752df0: Enable Codex Fast priority routing for official `gpt-6-astra` and `gpt-6-luna` requests.

## 0.64.2

### Patch Changes

- 5cf3ee2: Recognize `gpt-6.1-sol` for Codex Fast mode on the official OpenAI Codex endpoint.

## 0.64.1

### Patch Changes

- 69b4499: Remove app reset windows from the ChatGPT statusline while retaining them in detailed usage reports.
- Updated dependencies [178e2e4]
  - @narumitw/pi-tui-kit@0.65.3

## 0.64.0

### Minor Changes

- 12c03d4: Add Command Code (`command-code`) usage reporting for the official `@commandcode/pi-commandcode-provider` extension.

### Patch Changes

- ca8477b: Preserve available Command Code usage sections when an optional endpoint exhausts its transport deadline, reserve time within the overall deadline for mandatory credential revalidation, and preserve caller cancellation even when it races a timeout.

## 0.63.1

### Patch Changes

- 6d1150e: Hide ChatGPT app reset windows from the statusline while preserving plan percentages and resets and the detailed app report.

## 0.63.0

### Minor Changes

- 224e586: Automatically query ChatGPT plan usage through a validated same-account Codex companion login after native OpenAI OAuth verification. Remove the experimental companion setting and confirmation: stored `openaiCompanionUsage: false` no longer disables read-only requests, and obsolete values remain preserved on disk. Remove the companion login to restore web-only reporting; native inference is unchanged.
  
  Hide app used/remaining percentages in reports and the statusline while retaining app reset/window information, allowance caps, and registration validation. Keep safe web-only guidance for missing companion credentials and fail closed without stale quotas on invalid credentials or backend failures.
  
  This intentionally replaces the default-off opt-in with automatic behavior. The source remains experimental and uses undocumented endpoints; only one user-reported plan weekly comparison matched the web, not app values or broader live behavior.

## 0.62.0

### Minor Changes

- 504f6d8: Add default-off experimental native ChatGPT plan/app quota reporting through a separately validated same-account Codex companion login. Keep plan and app limits distinct, fail closed on invalid or ambiguous registration data, and preserve web-only reporting when disabled or the companion login is absent. Native inference, legacy Codex behavior, and reset restrictions are unchanged.

### Patch Changes

- e32b7e7: Fix experimental ChatGPT companion usage confirmation leaving Settings unfinished and the usage footer blank. Return to Settings after confirmation and refresh usage when the screen closes, without requiring a reload.

## 0.61.2

### Patch Changes

- c0dbf79: Recognize native OpenAI ChatGPT OAuth and show verified authentication status with a ChatGPT usage-settings link. Missing credentials remain authentication unavailable, and native auth failures are revalidated before display. Numerical quotas and reset times remain unavailable; OpenAI API-key usage reporting remains unsupported, and legacy Codex usage, Fast mode, and reset redemption are unchanged.

## 0.61.1

### Patch Changes

- 55b6a8f: Report DeepSeek balances that went slightly negative instead of failing the whole usage query.

## 0.61.0

### Minor Changes

- d6aea79: Add a Codex statusline preference for showing used quota percentages while keeping remaining quota as the default.

### Patch Changes

- 89b1a87: Enable Codex Fast routing for official `gpt-6-sol` requests.
- 56a1635: Display Kimi Coding monthly ratio quotas in usage reports and the statusline, and accept the top-level snake-case booster wallet.

## 0.60.11

### Patch Changes

- 751a296: Start Pi sessions without waiting for account-file locks or provider activation, while preserving fail-closed authentication by gating each provider's first use, allowing compatible usage queries to await pending activation, and cancelling stale startup work.
- Updated dependencies [e6db042]
  - @narumitw/pi-tui-kit@0.65.1

## 0.60.10

### Patch Changes

- 8abd5b7: Keep generated extension runtime graphs inside Pi's Jiti-loaded TypeScript path to avoid duplicate peer-runtime evaluation during startup. Add measured generated runtimes for Context Management, Herdr, and TypeSafe Search.

## 0.60.9

### Patch Changes

- 67a3049: Adapt provider, transcript, usage, deferred-tool, and telemetry behavior to Pi's current runtime contracts, including accurate cache-warming accounting and exclusion from ordinary generation traces.

## 0.60.8

### Patch Changes

- 721ec0a: Accept Kimi Coding usage responses that omit `used`/`remaining` counters when the quota is untouched, deriving missing counters from `limit` instead of reporting usage as unavailable.

## 0.60.7

### Patch Changes

- 0ece6da: Reuse pi-tui-kit's bounded frame renderer for the Usage settings screen while retaining the focused setting on short terminals.

## 0.60.6

### Patch Changes

- 157e6f8: Show fixed English hints for documented Z.AI business error codes, with HTTP-status and unknown-code fallbacks. Use the top-level code when the nested code is absent. Stop classifying credentials from provider message text or echoing error bodies. Z.AI quota failures now retain the error statusline, request backoff, and scheduled recovery instead of being reported as unsupported. Invalidate the matching cached Z.AI report on query failure so expired backoff retries do not restore stale usage.

## 0.60.5

### Patch Changes

- 81327a2: Report the explicit Z.AI no-GLM-Coding-Plan response as unsupported instead of publishing a usage error to the statusline. Invalidate previously cached usage when a credential becomes unsupported. Preserve query failures and scheduled retries for malformed quota responses, and omit provider error messages to avoid exposing echoed credentials.

## 0.60.4

### Patch Changes

- 306b481: Report a Z.AI credential with no GLM Coding Plan as unsupported instead of publishing a usage error to the statusline.

## 0.60.3

### Patch Changes

- cb85e77: Keep the Settings frame from hiding interactive rows in short terminals.
- 96ab4db: Render the standard horizontal frame around the pi-usage Settings screen.
- 4cf2daa: Render the usage menu with the standard horizontal frame used by other Pi extension menus.

## 0.60.2

### Patch Changes

- a5c4a61: Render consistent MiniMax Token Plan rows with zero countable quota as percent-based buckets, reject contradictory zero-total counts, fall back to the general group in the status chip, and show query-failed messages in the chip.

## 0.60.1

### Patch Changes

- cd0ee28: Add a provider-neutral usage target picker, starting with Fireworks accounts, and remove the free-form Fireworks account setting.

## 0.60.0

### Minor Changes

- bf71c9b: Add Z.AI plan support: query the undocumented `GET {origin}/api/biz/subscription/list` plan endpoint after the quota windows and report the GLM Coding Plan name and renewal date, falling back to the quota response's plan level when the plan endpoint is unavailable. Z.AI percentage windows now render usage bars in `/usage`, matching the Codex report. OpenCode Zen and xAI percentage windows now use the same shared usage bars. Z.AI window lengths and the session label derive from the payload's `(unit, number)` window pair instead of hardcoded constants, with the previous 5-hour and weekly values as fallbacks.

### Patch Changes

- c988f0a: Select the current valid Z.AI subscription instead of reporting an earlier expired plan.

## 0.59.0

### Minor Changes

- ed425e0: Add MiniMax Global and China Token Plan quota and pay-as-you-go balance reporting with deterministic credential routing.
- db89cb1: Add Vercel AI Gateway credit reporting with exact remaining balance and lifetime spend from the official credits endpoint.
- 6a23d01: Add Moonshot AI Global and China API balance reporting with region-bound credentials, shared environment-key safeguards, and native USD or CNY semantics.
- 0400845: Add trailing 30-day Baseten organization Model APIs spend reporting with credits and net subtotal.

### Patch Changes

- c3947f7: Prevent Codex reset countdown timers from crashing Pi when their captured extension context becomes stale during session replacement.

## 0.58.0

### Minor Changes

- 42d650a: Add Fireworks rated API spend reporting for the official fireworks provider, summarizing the trailing 30 days of rated costs per currency with serverless, dedicated-deployment, and training subtotals from the documented billing summary endpoint.
  
  The account slug is discovered through the documented account listing when exactly one account is visible; keys that can see several accounts set `fireworksAccountId` in `pi-usage.json`. Fireworks exposes no credit-balance or spend-cap endpoint, so the report claims only rated spend.

### Patch Changes

- Updated dependencies [fc6fab5]
- Updated dependencies [636fd3c]
  - @narumitw/pi-tui-kit@0.60.0

## 0.57.0

### Minor Changes

- 5c4f8ec: Remove the xAI usage setting and always offer xAI OAuth subscription reporting through explicit `/usage` actions without background or statusline requests.
- ac72cb1: Show compact Codex reset countdowns in the statusline by default, with a setting to restore the legacy window labels.

## 0.56.0

### Minor Changes

- bcb8197: Add exact DeepSeek API balance reporting for official runtime API keys.

## 0.55.0

### Minor Changes

- 948affd: Publish Z.AI remaining five-hour and weekly plan percentages in the statusline.

## 0.54.0

### Minor Changes

- c00bcfe: Add source-backed Kimi For Coding plan-window and booster-wallet usage reporting.
- 2681749: Add default-enabled xAI OAuth subscription usage reporting based on the official Grok Build implementation.
  
  xAI API-key accounts remain unsupported and are directed to the xAI console.

## 0.53.0

### Minor Changes

- bfb415e: Add Z.AI (GLM Coding Plan) usage support for the official zai and zai-coding-cn providers, reporting explicit used and remaining values for the rolling 5-hour and weekly plan windows, monthly MCP allowance with per-tool details, reset times, and the plan level.

## 0.52.3

### Patch Changes

- d74a181: Use the canonical OpenCode Go usage endpoint regardless of the selected model's base URL.

## 0.52.2

### Patch Changes

- 42e8940: Allow current-account consumers to verify named OAuth credentials through a process-local protocol, including GitHub Copilot usage and OpenAI Codex reset flows.

## 0.52.1

### Patch Changes

- 30bc076: Load each extension from a generated TypeScript runtime to reduce Jiti package startup work while preserving existing first-use boundaries.

## 0.52.0

### Minor Changes

- ab49f5b: Add OpenCode Go Zen usage reporting for rolling, weekly, and monthly quota windows.

## 0.51.0

### Minor Changes

- e71cf31: Add persistent OpenAI Codex Fast routing with a `/fast` shortcut, a contextual `/usage` toggle, explicit usage guidance, and effective statusline labeling.

## 0.50.0

### Minor Changes

- a5b0feb: Add safe redemption of earned OpenAI Codex usage-limit resets for the current matching Pi OAuth account.

### Patch Changes

- Updated dependencies [2d79365]
  - @narumitw/pi-tui-kit@0.50.0
