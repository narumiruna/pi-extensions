---
"@narumitw/pi-usage": patch
---

Accept `limit_7d` as the weekly ratio key in Kimi For Coding usage responses. Authenticated live responses now report the weekly ratio row as `usages.limit_7d` next to `limit_5h`; previously only `limit_week` was recognized, so a ratio-only weekly window would have been dropped. `limit_week` keeps precedence when both keys are present, and explicit count-based weekly windows still take precedence over either ratio key.
