---
"@narumitw/pi-sync": patch
---

On Windows, allow writes when the recorded daemon has exited and its unchanged, empty owner lock predates the current boot. Keep the lock and recovery records. Identify remaining ownership blocks without suggesting `/sync diff`.
