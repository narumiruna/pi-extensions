---
"@narumitw/pi-analytics": patch
---

Determine recovered HTTP provider errors from generation completion rather than relying on a subsequent HTTP 200 response alone, so failed streams after `429 -> 200` do not count as recovered and successful retries from adapters that only report failed HTTP responses do.
