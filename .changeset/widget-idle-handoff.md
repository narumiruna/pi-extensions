---
"@narumitw/pi-tui-kit": minor
"@narumitw/pi-progress": patch
"@narumitw/pi-subagents": patch
---

Let editor status views observe the command's idle transition when a run is unconfirmed. Progress and Subagents now count the first successful reply to a queued user message after manual compaction or tree navigation, while excluding runs already in preparation. Navigation preserves a pending reply rule only when the widget content is unchanged.
