# ADR: Continue once after a committed Context Management checkpoint

## Status

Accepted.

## Context

Pi can retry a request or dispatch queued work after compaction. Starting
another request can duplicate work. Resetting the allowance at every
`agent_start` can also let a continuation trigger another continuation.

## Decision

Start the allowance at `before_agent_start`, after pre-prompt compaction.
Treat an automatic Context Management result as a candidate until a matching
`session_compact` confirms the active entry. Discard it if Pi will retry or
if an ordinary session request follows the commit. The separate maintenance
request does not count as resumed work.

Consume the candidate at its first settlement check, even if another extension
continues. Recheck the run, route, settings and checkpoint before adding a
continuation message. Defer to runnable queued work or an existing runnable
continuation. Use `ctx.hasPendingMessages()` for the queue: context-only
messages in the settlement preview's `pendingMessages` can make
`canContinue` true without scheduling a request. After a completed assistant
response, a continuation flag alone cannot restart work. Supply the
continuation message as well as the flag.

## Consequences

A repeated settlement cannot replay the candidate. The extension can prompt
for more work at most once per user run, not once per checkpoint. This does
not establish whether the task is complete.

See [the lifecycle handlers](../../packages/pi-codex-compact/src/codex-compact.ts)
and [continuation tests](../../packages/pi-codex-compact/test/auto-continuation.test.ts).

Keep the aborted session owner until `session_start` replaces it.
Otherwise a queued event from the old context could create a fresh
controller after shutdown and resume work.
