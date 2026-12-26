---
"@narumitw/pi-goal": minor
---

Let one trusted extension verify `goal_complete` through `pi-goal:verify:v1` before a Goal ends. Missing work goes back to the agent; verification errors pause the Goal. Without a verifier, the existing completion checks still apply. The `summary` input now accepts up to 16,000 characters.
