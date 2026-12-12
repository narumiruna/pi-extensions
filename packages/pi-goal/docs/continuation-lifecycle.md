# Pi Goal lifecycle constraints

[Back to README](../README.md)

## Public continuation boundary and remaining limits

Unlike Codex core, Pi extensions cannot reserve an idle turn atomically. Another extension can start work between the idle check and a Goal prompt send; the [workflow mutex](../src/workflow-mutex.ts) only coordinates participants.

A migration from the [settled dispatcher](../src/runtime.ts) to Pi's in-run `agent_before_settle` must account for recovery, queued input, and cancellation. Standalone manual compaction has no `agent_settled` event. Pi can reject a send inside `session_compact` before it clears the compaction controller.

## Optional usage-limit recovery

If the public [`usage:query:v1` protocol](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-usage/docs/api/usage-v1.md) cannot establish which limits apply, keep the fallback. The [reset hint selector](../src/usage-reset.ts) must not infer applicability from display labels, private IDs, or cache expiry. A reset hint is neither proof of quota nor a provider retry guarantee. A usage service must not start a Goal turn.

## Compaction persistence

Verify the published reader-only package with [same-branch objective references](../src/persistence.ts) (`objectiveEntryId`) before enabling reference writes in a separate release.

Older readers cannot restore references. Before downgrading, open the needed branch with a reader that accepts references and let it save a full checkpoint. This does not rewrite historical branch points. Use a compatible reader to revisit references there.
