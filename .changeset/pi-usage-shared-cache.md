---
"@narumitw/pi-usage": minor
---

Share usage reports between Pi processes to avoid duplicate requests and 429 errors. Except for Antigravity and native OpenAI without a companion login, reports are reused for five minutes from `pi-usage.cache.json`, next to `pi-usage.json`, also after a restart. When several processes need the same report, one sends the request and the others wait for it. After a 429, automatic checks for that account stop in every process until the provider's `Retry-After` time, or for five minutes if there is none. **Refresh current usage** still ignores earlier reports.
