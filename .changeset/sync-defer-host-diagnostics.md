---
"@narumitw/pi-sync": patch
---

Reduce cold Pi Sync startup work by loading client diagnostics only when enabled or used, and loading the sync state reader only when a check or command needs it. Session protection, daemon admission, and recovery still finish at the same readiness boundaries.
