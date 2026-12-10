---
"@narumitw/pi-fleet": minor
---

Add a `launchTimeoutMs` setting for the child readiness deadline, which was fixed at 15 seconds.

A Pi process that loads a large extension set can take longer than 15 seconds to start in a new pane, and the parent then reported a readiness timeout for a child that was already running. The deadline now reads from `pi-fleet.json` (1000 to 600000 ms, default unchanged) and the timeout error names the value that applied.
