# Pi Goal lifecycle constraints

[Back to README](../README.md)

## Public continuation boundary and remaining limits

An idle check does not reserve a turn. Another extension can start work between the check and a Goal prompt send; the [workflow mutex](../src/workflow-mutex.ts) only coordinates participants.

Pi exposes `agent_before_settle` for in-run continuation. Goal instead sends a follow-up from the [settled dispatcher](../src/runtime.ts). A migration must account for recovery, queued input, and cancellation, not just the happy path. Standalone manual compaction has no `agent_settled` event; Pi can also reject a send inside `session_compact` before it clears the controller, even if the context reports idle.

## Optional usage-limit recovery

The [reset hint selector](../src/usage-reset.ts) uses the public [`usage:query:v1` protocol](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-usage/docs/api/usage-v1.md). If the protocol cannot establish applicability, keep the fallback rather than infer it from display labels, private IDs, or cache expiry. A reset hint is neither proof of quota nor a provider retry guarantee. The [settled dispatcher](../src/runtime.ts) owns prompt delivery; a usage service must not start a Goal turn.

## Compaction persistence

The [checkpoint reader](../src/persistence.ts) accepts full `goal-state` snapshots and same-branch objective references (`objectiveEntryId`). The runtime writes full snapshots and `{ goal: null }` for clear. Enable reference writes only in a separate release after verifying the published reader-only package.

Older readers cannot restore references. Before downgrading, open the needed branch with a reader that accepts references and writes full snapshots. This writes a new full checkpoint; it does not rewrite historical branch points. Use a compatible reader to revisit historical references.
