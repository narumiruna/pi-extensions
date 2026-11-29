---
"@narumitw/pi-sync-daemon": patch
---

Rename the daemon's operational log to `pi-sync-lifecycle.log` so its owner is clear. `status` still reports `lifecycle.log` for older owners, and existing logs are left untouched.
