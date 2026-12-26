---
"@narumitw/pi-accounts": minor
"@narumitw/pi-subagents": minor
---

Bind each subagent's chat requests to the verified Pi Accounts selection for its provider at spawn time. Parent switches and normal OAuth refresh do not redirect the job. Removing or replacing the account blocks the next request instead of switching logins. Upgrade both packages to use this feature.
