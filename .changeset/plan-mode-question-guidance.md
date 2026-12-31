---
"@narumitw/pi-plan-mode": patch
---

When questionnaires are enabled, instruct the planner to call `plan_mode_question` for unresolved decisions before asking in plain text. Allow that fallback only when the tool reports unavailable UI or cancellation. Preserve earlier instructions when replaying a compacted session.
