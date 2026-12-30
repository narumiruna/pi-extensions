---
"@narumitw/pi-usage": minor
---

Show Claude five-hour and weekly plan limits for Claude subscription logins. `/usage` lists both windows with reset times, and the statusline mirrors Codex, for example `claude 85% ↻ 2h53m · 98% ↻ 4d4h`. The new `claudePlanLimits` setting is On by default, so pi-usage now calls Anthropic's undocumented usage endpoint for these logins unless it is set to `false`. The new `claudeStatusPercentage` setting selects remaining (default) or used percentages. `anthropicExtraUsage` still controls only extra-usage spending and stays Off by default; when both are On, the statusline shows plan limits if the account has them.
