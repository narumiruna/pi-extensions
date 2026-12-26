---
"@narumitw/pi-goal": minor
---

Rename the worker's `goal_complete.summary` input to `evidence` and the optional `completionSummary` setting to `finalReport`. Older tool calls still work, and the next settings save preserves existing report preferences under the new name. Disabling the final report does not skip verification.
