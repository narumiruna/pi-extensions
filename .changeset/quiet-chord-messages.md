---
"@narumitw/pi-agentfs": patch
"@narumitw/pi-chat": patch
"@narumitw/pi-chrome-devtools": patch
"@narumitw/pi-starship": patch
"@narumitw/pi-subagents": patch
"@narumitw/pi-sync": patch
---

Use a private Chord IPC channel for each standard Node.js Pi subagent instead of opening a local TCP listener. Other launchers continue to use authenticated loopback TCP on demand. Preserve the existing tools, message limits, and retry behavior.

Reuse Pi's output limits and text extraction in AgentFS, Chrome DevTools, Starship, Subagents, and Sync. Share cancellation handling across Chat's network operations and preserve split Unicode output in Subagents.
