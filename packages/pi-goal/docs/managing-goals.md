# Migrating from ordered goals

[Back to README](../README.md)

Pi Goal no longer restores goals from `<getAgentDir()>/pi-goal-state.json` (normally `~/.pi/agent/pi-goal-state.json`). Copy your objective from that file before starting a Goal or running `/goal clear`. A failed start or `/goal clear` can delete the entry for your working directory.

The standalone `pi-goals` experiment used a different session format. The experimental ordered queue has been removed. Combine the remaining tasks into one objective with `/goal <objective>`. To reprioritize an existing goal, use `/goal edit` and specify which work not to repeat:

```text
/goal edit task b is complete; do task a next; then continue task c and task d; do not redo task b unless verification shows it is incomplete.
```

If a legacy session warns about a former queue command, quote the first word to use it literally, as in `/goal "skip" this step`.
