---
"@narumitw/pi-codex-compact": patch
---

Reuse Pi's session cache key and transcript prefix for Codex Remote V2 compaction. Keep later prompt and tool updates in place when replaying checkpoints so they do not invalidate the cached prefix.
