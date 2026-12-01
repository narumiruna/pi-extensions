---
"@narumitw/pi-worktree": patch
---

Load Git worktree management only when `/worktree` runs in TUI or RPC mode. Keep settings reload and shutdown ordering unchanged, and discard a pending menu if its session changes.
