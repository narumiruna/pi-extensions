# Antigravity

[Provider guides](./README.md) · [Package README](../../README.md)

Use a Pi extension that registers models under the provider ID `antigravity`. Installing the CLI alone does not add a provider to Pi.

1. Install the Antigravity CLI and sign in to the account you want to check.
2. Verify the login and quota pools with `agy --print /usage --output-format json`.
3. Select an `antigravity` model in Pi and run `/usage`.

## Account and refresh behavior

Usage comes from the **CLI login**, not a Pi API key. Check that your model extension uses the same login. Pi cannot verify the match.

The extension runs the executable specified by `AGY_BIN`, or looks for `~/.local/bin/agy`, `/usr/local/bin/agy`, then `agy` on `PATH`. Use a trusted executable. It runs with Pi's process permissions and inherits its environment.

The statusline can run the CLI automatically, including at session start and on each turn with an Antigravity model. A usage query runs the CLI with a timeout. It does not reuse earlier reports or read the bridge cache because those reports cannot be matched to the active login. Cache-only usage API calls do not start the CLI. If a query fails, check your CLI login and select **Refresh current usage** in `/usage` to retry.

## Quota pools

The menu shows the remaining percentage and any reset time under each pool name. If names repeat, the menu adds the short pool label to each heading. Gemini and third-party models such as Claude and GPT can have separate five-hour and weekly allowances. The statusline displays the `3p` pool as `3rd-party`. Example without reset times:

```text
agy gemini 5h:94% · wk:97% · 3rd-party 5h:100% · wk:78%
```

Future resets use the [countdown template](../statusline-display.md). Other window types appear only in the menu and API. The parser is tested with sample CLI responses, not a live account.
