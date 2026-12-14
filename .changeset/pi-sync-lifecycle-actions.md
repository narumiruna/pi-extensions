---
"@narumitw/pi-sync": minor
---

Choose **On startup** (Off, Check only, Pull only, Sync) and **On shutdown** (Off, Push only, Sync) independently for each setup. Both default to Off for new setups. Shutdown Sync skips the transfer if another registered Pi uses the same agent directory or Pi Sync cannot verify exclusive access.

Existing setups keep their previous behavior until you confirm conversion. Adding or converting a setup requires settings version 10. Older clients cannot read any setup in the upgraded file. Remote snapshots are unchanged.
