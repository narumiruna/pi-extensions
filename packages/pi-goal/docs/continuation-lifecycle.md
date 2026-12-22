# Pi Goal lifecycle constraints

[Back to README](../README.md)

## Public continuation boundary and remaining limits

When an active Goal finishes a run without meeting its objective, `agent_end` records an intent. It does not send a prompt. Pi can still retry a failed request, compact the context, or process queued input.

At `agent_settled`, [Goal](../src/runtime.ts) checks the current session, Goal, iteration, tools and limits. It submits one hidden `pi-goal-continuation` message only when Pi is idle and reports no pending input. A due wait deadline uses the same delivery path. Manual compaction can finish without `agent_settled`, so its existing callback checks eligibility again after Pi releases the compaction controller. If a settings change fails, Goal restores that callback only for the same session and pending intent.

Pi records a custom session entry, not a user message. The model receives the full continuation instructions. The `input` hook does not run. Extensions that count user activity should use the session role, not the provider's rendering of the message.

- At `before_agent_start`, Goal can supply the current contract for a matching custom trigger. Some hosts skip this event for custom runs.
- At `message_start`, Goal checks the hidden message against the pending delivery, including its fresh marker and original text. A user prompt that quotes the marker does not become automatic work.
- At the first `context` event, the [delivery guard](../src/continuation.ts) checks ownership again. Only the matching ticket can authorize the continuation. Later tool calls and retries reuse the accepted context. A delivery that lost ownership cannot charge or stop a replacement Goal. If routing fails before the first `context` event, Goal releases the ticket at `turn_end` so Pi can retry the same instructions.

In either path, the guard asks `GoalRuntime` to release the ticket it matched at `message_start`. The runtime checks the marker again before clearing the ticket. A replacement can have the same Goal ID and iteration, but it has a new marker.

Pi can save a canceled trigger before Goal can stop it. Goal filters the rejected message out of the current request. On Pi versions with `turn_end` context edits, it also removes the entry from the model context used for later requests and compaction. The raw session entry remains. On older versions, Goal saves the rejected session entry ID and filters later `context` events. This fallback cannot change a summary that Pi builds directly from session entries.

When you reopen that session on a newer Pi version, Goal matches saved IDs only to entries that still contribute messages to the model context. This keeps the original message when a later context edit removes a replay with the same marker.

Input already queued at settlement prevents dispatch. Once Pi has started a run, its streaming rules apply. A user message delivered before the first request supersedes the continuation. Goal steers an explicit replacement into that request. If the user queues a follow-up during startup, Goal lets Pi finish the current turn and deliver the follow-up. Aborting instead can strand the message in the queue or return it to the editor.

Submission during settlement keeps Pi's ordering within the current batch. Deferring the send to a timer could overtake an earlier prompt still in input preparation, or miss the end of a print session. The public API cannot reserve the next run or reveal every deferred action. In particular, nested runs can delay an input waiting in an outer batch. The [workflow mutex](../src/workflow-mutex.ts) only coordinates participants.

## Completion report startup

Pi can queue a new Goal while it prepares the previous Goal's report. Goal sends the new prompt as a steering message in this case. Pi delivers it before the first model request. Goal removes the old report from context and lets the new prompt take over. Aborting at the start of the report would return the queued prompt to the TUI editor.

Pi 1.9.0 does not tell a `message_start` handler whether a custom message came from a prompt attachment or the steering queue. Both can arrive before the report's first response. To submit a separate task that needs tools during report startup, use `pi.sendMessage(message, { triggerTurn: true, deliverAs: "followUp" })`. Pi delivers the task after the report releases its tool guard.

## Optional usage-limit recovery

If the public [`usage:query:v1` protocol](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-usage/docs/api/usage-v1.md) cannot establish which limits apply, keep the fallback. The [reset hint selector](../src/usage-reset.ts) must not infer applicability from display labels, private IDs, or cache expiry. A reset hint is neither proof of quota nor a provider retry guarantee. A usage service must not start a Goal turn.

## Compaction persistence

Verify the published reader-only package with [same-branch objective references](../src/persistence.ts) (`objectiveEntryId`) before enabling reference writes in a separate release.

Older readers cannot restore references. Before downgrading, open the needed branch with a reader that accepts references and let it save a full checkpoint. This does not rewrite historical branch points. Use a compatible reader to revisit references there.
