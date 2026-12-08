---
"@narumitw/pi-goal": patch
---

Wake new `goal_wait` calls once after five minutes by default if no external wake message arrives. This can start a paid model turn. Change the delay under **Settings… → Default wait deadline** or with `defaultWaitDelayMs` in `pi-goal.json`. Choose **Off** or set the value to `null` to disable the default timer. Explicit delays and existing waits are unchanged.
