# Pi Goal lifecycle constraints

[Back to README](../README.md)

## Public continuation boundary and remaining limits

Unlike Codex core, Pi extensions cannot reserve an idle turn atomically. Another extension can start work between the idle check and a Goal prompt send; the [workflow mutex](../src/workflow-mutex.ts) only coordinates participants.

A migration from the [settled dispatcher](../src/runtime.ts) to Pi's in-run `agent_before_settle` must account for recovery, queued input, and cancellation. Standalone manual compaction has no `agent_settled` event. Pi can reject a send inside `session_compact` before it clears the compaction controller.

## Completion report startup

Pi can queue a new Goal while it prepares the previous Goal's report. Goal sends the new prompt as a steering message in this case. Pi delivers it before the first model request. Goal removes the old report from context and lets the new prompt take over. Aborting at the start of the report would return the queued prompt to the TUI editor.

Pi 1.9.0 does not tell a `message_start` handler whether a custom message came from a prompt attachment or the steering queue. Both can arrive before the report's first response. To submit a separate task that needs tools during report startup, use `pi.sendMessage(message, { triggerTurn: true, deliverAs: "followUp" })`. Pi delivers the task after the report releases its tool guard.

## Optional usage-limit recovery

If the public [`usage:query:v1` protocol](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-usage/docs/api/usage-v1.md) cannot establish which limits apply, keep the fallback. The [reset hint selector](../src/usage-reset.ts) must not infer applicability from display labels, private IDs, or cache expiry. A reset hint is neither proof of quota nor a provider retry guarantee. A usage service must not start a Goal turn.

## Compaction persistence

Verify the published reader-only package with [same-branch objective references](../src/persistence.ts) (`objectiveEntryId`) before enabling reference writes in a separate release.

Older readers cannot restore references. Before downgrading, open the needed branch with a reader that accepts references and let it save a full checkpoint. This does not rewrite historical branch points. Use a compatible reader to revisit references there.
