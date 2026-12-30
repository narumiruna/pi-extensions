---
"@narumitw/pi-plan-mode": patch
---

Clarify that Plan mode must call `plan_mode_question` when a material decision remains instead of ending with a plain-text question, falling back to plain text only when the tool reports unavailable UI or cancellation.
