---
"@narumitw/pi-firecrawl": patch
---

Migrate the old hosted Firecrawl v1 URL to v2 when it is set through either endpoint environment variable. This includes equivalent HTTPS URLs with the default port or a mixed-case hostname. Leave custom URLs unchanged. Reject retired v1 request options before sending them and show their replacements. Keep the five-result search default unless the caller sets a limit.
