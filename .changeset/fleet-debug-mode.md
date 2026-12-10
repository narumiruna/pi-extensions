---
"@narumitw/pi-fleet": minor
"@narumitw/pi-sync": patch
---

Pi Fleet: add an opt-in Debug mode to `/fleet` Settings. When enabled at session start, it records sanitized events in `pi-fleet.log` and makes `pi_fleet_debug` available for live terminal preflight and local group diagnostics.

Pi Sync: keep `pi-fleet.log` at the agent root out of sync, even when a selection re-includes all files.
