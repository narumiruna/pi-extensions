---
"@narumitw/pi-codex-compact": patch
---

Fix blocked compaction after switching from a Responses checkpoint to a Pi-native model. Explicitly select Summarize to carry the recovered text into the first native summary. During an issuer outage (HTTP 503), the TUI can offer visible-only compaction. Accepting it drops older history from active context with no automatic restore.
