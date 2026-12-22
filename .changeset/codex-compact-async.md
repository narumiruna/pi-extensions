---
"@narumitw/pi-codex-compact": minor
---

Add opt-in async compaction for Remote V2. Prepare a checkpoint while work continues and reuse it at Pi's automatic threshold without losing later messages or tool results. Background requests can consume quota even when discarded. Keep a v4-compatible version for replay after turning async compaction off.
