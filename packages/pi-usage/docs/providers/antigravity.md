# Antigravity

[Provider guides](./README.md) · [Package README](../../README.md)

Use a Pi extension that registers models under the provider ID `antigravity`. Installing the CLI alone does not add a provider to Pi. Both configured-provider menus include Antigravity when Pi lists an Antigravity model, even without a Pi API key.

1. Install the Antigravity CLI and sign in to the account you want to check.
2. Verify the login and quota pools with `agy --print /usage --output-format json`.
3. Select an `antigravity` model in Pi and run `/usage`.

## Account and refresh behavior

Usage comes from the **CLI login**, not a Pi API key. Check that your model extension uses the same login. Pi cannot verify the match.

The extension runs the executable specified by `AGY_BIN`, or looks for `~/.local/bin/agy`, `/usr/local/bin/agy`, then `agy` on `PATH`. Use a trusted executable. It runs with Pi's process permissions and inherits its environment.

The statusline can run the CLI automatically, including at session start and on each turn with an Antigravity model. A usage query runs the CLI with a timeout. It does not reuse earlier reports or read the bridge cache because those reports cannot be matched to the active login. Cache-only usage API calls do not start the CLI.

For 30 seconds after a failed CLI query, automatic checks and usage API refreshes return the failure without running the CLI again. Changing the CLI login does not clear this delay. To retry immediately, select an Antigravity model and choose **Refresh current usage** in `/usage`.

## Quota pools

The menu shows the remaining percentage and any reset time under each pool name. If a quota has no name or ID, the menu uses its window type. If pool names repeat, the menu adds the short pool label to each heading. The usage API rounds the remaining percentage to one decimal place and subtracts it from 100 to calculate the used percentage.

Gemini and third-party models such as Claude and GPT can have separate five-hour and weekly allowances. The statusline displays the `3p` pool as `3rd-party`. Example without reset times:

```text
agy gemini 5h:94% · wk:97% · 3rd-party 5h:100% · wk:78%
```

Future resets use the [countdown template](../statusline-display.md). An empty countdown template hides those windows. Minute updates run only when `template` includes `{windows}` and `countdown` includes `{reset}`. Other window types appear only in the menu and API. The parser is tested with sample CLI responses, not a live account.
