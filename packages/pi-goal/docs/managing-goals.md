# Migrating from ordered goals

[Back to README](../README.md)

Older versions stored unfinished goals by working directory in `~/.pi/agent/pi-goal-state.json`. The standalone `pi-goals` experiment also used a different session format.

The experimental ordered queue has been removed. Combine the remaining tasks into one objective with `/goal <objective>`. To reprioritize an existing goal, use `/goal edit` and specify which work not to repeat:

```text
/goal edit task b is complete; do task a next; then continue task c and task d; do not redo task b unless verification shows it is incomplete.
```

If a legacy session warns about a former queue command, quote the first word to use it literally, as in `/goal "skip" this step`.
