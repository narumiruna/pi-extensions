---
"@narumitw/pi-sync-daemon": patch
"@narumitw/pi-sync": patch
---

Protect the open session of a Pi that starts before sync is configured or before the daemon runs. The daemon checks these private registrations before local writes, including forced pulls and recovery. Both the Pi Sync client and the running daemon must include this change.
