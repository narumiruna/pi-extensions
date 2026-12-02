---
"@narumitw/pi-sync": patch
---

Ignore lifecycle events for a retired Pi Sync client, and guide `/sync` and Debug mode users to reattach with `/reload` when the session binding is unavailable. Keep shutdown work separate from the active client binding.
