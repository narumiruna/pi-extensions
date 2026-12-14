---
"@narumitw/pi-codex-compact": patch
---

Reuse the leading prompt from an earlier `context_with_system` hook during Codex Remote V2 threshold compaction, including after a model switch. Fall back to the saved transcript when replaying a merged prompt could duplicate system updates.
