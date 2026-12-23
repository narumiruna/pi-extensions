---
"@narumitw/pi-agentfs": patch
"@narumitw/pi-chat": patch
"@narumitw/pi-chrome-devtools": patch
"@narumitw/pi-starship": patch
"@narumitw/pi-sync": patch
---

Reuse Pi's output limits in AgentFS and its text extraction helper in AgentFS, Chrome DevTools, Starship, and Sync. Keep the existing text separators and truncation notices. Share cancellation handling between Chat's room and directory network operations.
