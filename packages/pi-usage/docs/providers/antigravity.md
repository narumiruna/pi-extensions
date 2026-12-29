# Antigravity

[Provider guides](./README.md) · [Package README](../../README.md)

Use a Pi extension that registers models under the provider ID `antigravity`. Installing the CLI alone does not add a provider to Pi. Both configured-provider menus include Antigravity when Pi lists an Antigravity model, even without a Pi API key.

1. Install Antigravity CLI 1.5.22 or later and sign in to the account you want to check.
2. Verify the login and quota pools with `agy usage --json`.
3. Select an `antigravity` model in Pi and run `/usage`.

## Upgrading an existing alias

The provider ID `antigravity` now refers to the CLI login. If you used that ID for a [same-origin alias](./README.md#same-origin-alias-providers), rename the alias in its provider registration, configure its credential under the new ID, and reselect the model. Check the billing target in `/usage`. Pi Usage does not migrate credentials or saved targets.

If the registration and any selected or listed model still match a supported alias origin, `/usage` asks you to rename the alias instead of running `agy`. The usage API returns `auth-unavailable` on refresh. If the provider registration changes, the next menu display or statusline update discards figures from the earlier registration. If an Antigravity model is still active, the statusline checks again in five minutes.

## Account and refresh behavior

Usage comes from the **CLI login**, not a Pi API key. Check that your model extension uses the same login. Pi cannot verify the match.

Set `AGY_BIN` to the absolute path of a trusted executable outside the project. On Windows, use the full path to `agy.exe`. On other systems, if `AGY_BIN` is unset, Pi Usage checks `~/.local/bin/agy` and then `/usr/local/bin/agy`. It does not search `PATH` or the current directory. The executable runs with Pi's process permissions and inherits its environment.

The statusline, `/usage`, and usage API refreshes run `agy usage --json` with a timeout. Pi Usage never falls back to print mode, which can start interactive sign-in. It does not reuse earlier reports or read the bridge cache because those reports cannot be matched to the active login. Cache-only usage API calls do not start the CLI.

The statusline checks usage at session start, on each turn with an Antigravity model, and every five minutes after a successful check. If a status check fails, scheduled checks pause until a new turn, model or account selection, or `/usage` triggers a successful check. Cancelling the initial `/usage` check instead clears the previous quota and schedules another check in five minutes.

For 30 seconds after a failed CLI query, ordinary checks and usage API refreshes return the failure without running the CLI again. Changing the CLI login does not clear this delay. To retry immediately, select an Antigravity model and choose **Refresh current usage** in `/usage`.

## Quota pools

The menu shows the remaining percentage and any reset time under each pool name. If a quota has no name or ID, the menu uses its window type. If pool names repeat, the menu adds the short pool label to each heading. The usage API rounds the remaining percentage to one decimal place and subtracts it from 100 to calculate the used percentage.

Gemini and third-party models such as Claude and GPT can have separate five-hour and weekly allowances. The statusline displays the `3p` pool as `3rd-party`. Example without reset times:

```text
agy gemini 5h:94% · wk:97% · 3rd-party 5h:100% · wk:78%
```

Future resets use the [countdown template](../statusline-display.md). An empty countdown template hides those windows. Minute updates run locally only when `template` includes `{windows}` and `countdown` includes `{reset}`. At a reset, Pi Usage runs the CLI once if a quota percentage or countdown is visible before or after the reset. A provider-only template updates locally. A reset does not close an open `/usage` menu. If you choose **Refresh current usage** during a reset check, the manual check takes priority. If you cancel it, the menu asks you to refresh instead of showing the pre-reset quota.

Other window types appear only in the menu and API. The parser is tested with sample CLI responses, not a live account.
