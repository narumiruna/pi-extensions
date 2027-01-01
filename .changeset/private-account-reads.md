---
"@narumitw/pi-accounts": patch
---

Skip redundant permission changes when reading account files already set to 0600 so they remain readable in sandboxes that deny chmod.
