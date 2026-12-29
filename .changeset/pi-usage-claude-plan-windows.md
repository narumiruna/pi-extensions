---
"@narumitw/pi-usage": minor
---

Show Claude five-hour and weekly plan limits when Claude usage is enabled. `/usage` lists both windows with reset times, and the statusline mirrors Codex, for example `claude 85% ↻ 2h53m · 98% ↻ 4d4h`. The new `claudeStatusPercentage` setting selects remaining (default) or used percentages, like `codexStatusPercentage` does for Codex. Without plan windows, extra-usage reporting and its statusline are unchanged. The settings screen now calls this option "Claude usage"; the `anthropicExtraUsage` key and its Off default are unchanged.
