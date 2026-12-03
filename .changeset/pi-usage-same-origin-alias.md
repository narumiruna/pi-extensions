---
"@narumitw/pi-usage": minor
---

Report usage for same-origin alias providers: a custom provider id whose selected model and registration reuse a built-in adapter's official origin now queries that adapter's endpoints with the alias provider's own registration, credentials, and display name instead of staying unsupported. All origin conditions must hold and the query still fails closed before sending a credential to any non-official origin.
