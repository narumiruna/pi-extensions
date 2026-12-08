# pi-goal interruption and continuation lifecycle

[Back to README](../README.md)

This note records the current lifecycle contract behind `@narumitw/pi-goal`. It explains the
extension's settled-boundary dispatcher, retry and compaction ownership, and the remaining races in
that idle-dispatch design. It does not describe every continuation API available in Pi.

## Scope and authority

Source and test paths below are relative to the repository root. Tests are not included in the published package.

The maintained implementation and tests are authoritative:

- `packages/pi-goal/src/goal.ts`
- `packages/pi-goal/src/lifecycle.ts`
- `packages/pi-goal/src/errors.ts`
- `packages/pi-goal/src/runtime.ts`
- `packages/pi-goal/src/tools.ts`
- `packages/pi-goal/src/tool-policy.ts`
- `packages/pi-goal/src/accounting.ts`
- `packages/pi-goal/src/safety.ts`
- `packages/pi-goal/src/prompts.ts`
- `packages/pi-goal/src/goal-contract.ts`
- `packages/pi-goal/src/workflow-mutex.ts`
- `packages/pi-goal/src/wait.ts`
- `packages/pi-goal/src/usage-limit-recovery.ts`
- `packages/pi-goal/src/usage-reset.ts`
- `packages/pi-goal/test/goal-continuation.test.ts`
- `packages/pi-goal/test/goal-error-lifecycle.test.ts`
- `packages/pi-goal/test/errors.test.ts`
- `packages/pi-goal/test/goal-native-recovery.test.ts`
- `packages/pi-goal/test/goal-unknown-error-waiting.test.ts`
- `packages/pi-goal/test/goal-wait.test.ts`
- `packages/pi-goal/test/goal-run-protocol.test.ts`
- `packages/pi-goal/test/goal-cache-contract.test.ts`
- `packages/pi-goal/test/workflow-mutex.test.ts`
- `test/plan-goal-coexistence.test.ts`
- `packages/pi-goal/test/goal-runtime-smoke.mjs`

The package README owns the public command, settings, status, and interruption contract. This note
keeps only the internal lifecycle rationale and public-API boundaries.

## Settled continuation contract

`pi-goal` separates outcome classification from continuation dispatch:

1. `turn_end` accounts completed model responses owned by automatic Goal work and enforces an
   optional configured response cap, except for the narrowly owned quota rejection described below.
2. `agent_end` records final usage, classifies the run outcome, applies the no-progress guard, and
   creates an in-memory continuation intent for an eligible active goal. It does not send the normal
   continuation.
3. `agent_settled` runs after retry, automatic compaction, steering, and follow-up work drains.
   It first honors recovery cancellation, then selects final usage-limit, provider-waiting, or compaction-blocked state before an ordinary continuation can dispatch.
4. Continuation dispatch re-reads the active goal, requires matching ownership, `ctx.isIdle()`, and
   no pending messages. Repeated settled events cannot consume one intent twice.

Standalone manual compaction does not emit `agent_settled`, so `session_compact` invokes the same
single-flight idle dispatcher as a narrow fallback. It does not introduce a second continuation
path or bypass the idle and pending-message gates.

## Ownership and stale-delivery protection

Goal-owned kickoff, resume, active-edit, and continuation prompts carry bounded markers tied to the
originating goal id. Continuation tickets also include the goal iteration and a unique nonce. Intent
and accepted delivery are tracked separately so cancellation can cover both a not-yet-dispatched
continuation and a prompt that was accepted by Pi but lost the non-atomic start race.

At `input`, `before_agent_start`, and later lifecycle boundaries, the runtime revalidates the active
goal id, prompt marker, status, and run ownership before mutating state. Session replacement
separately clears pending prompt, continuation, recovery, and run ownership. A newer user or extension
turn can supersede old continuation intent. A delayed prompt from a replaced, stopped, cleared, or
completed goal cannot reactivate work or overwrite a newer goal.

The last eligible ended Goal identity remains available until settlement so cancellation before a native recovery event cannot dispatch a continuation.
New runs and session teardown invalidate that identity; cancellation cannot pause a replacement Goal.
New manual input also clears unclaimed length-recovery ownership at the same boundaries as provider recovery, while a queued interactive follow-up preserves ownership until that follow-up starts.
The runtime owns unconfirmed length candidates so an accepted `goal_wait` can invalidate older candidates.
A length response after that wait can reserve a fresh candidate before either progress or final-state publication, allowing synchronous listeners to supersede it safely.

Goal's idle dispatcher does not atomically reserve a turn. Another extension can still win after
`ctx.isIdle()` and pending-message checks. Goal markers, start-boundary revalidation, and later fresh
intent recovery bound this race. This is a limit of the current dispatcher, not proof that Pi has no
public continuation boundary; see [Public continuation boundary and remaining limits](#public-continuation-boundary-and-remaining-limits).

Goal also participates independently in the anonymous `workflow:mutex:v1` protocol.
An active or waiting Goal retains cooperative ownership across normal work, continuation delivery, compaction, and provider recovery.
Admission rejects another cooperating workflow before Goal state, tools, persistence, prompts, status, or timers change.
The mutex does not reserve a Pi turn and cannot coordinate trusted extensions that do not participate in the protocol.

## Stable helper-tool envelope

`goal_complete`, `goal_blocked`, and `goal_wait` are registered once and keep stable provider-visible schemas from startup.
Their visibility alone does not activate Goal mode because each tool requires the latest effective active Goal contract and matching goal id.
The extension does not add mode-only `promptSnippet` or `promptGuidelines` metadata and does not mutate the active tool set during Goal lifecycle transitions.
A restrictive external allowlist can still hide Goal tools; Goal start and restore require `goal_complete` and `goal_blocked` without widening that allowlist, while `goal_wait` remains optional for ordinary Goal work.

## External wait deadlines

A new `goal_wait` uses the explicit delay if supplied. Otherwise it uses the [configured default](./settings.md#default-wait-deadline): five minutes for an omitted setting, or no timer for **Off**.
Only the tool resolves this default. Provider-error waits remain deadline-free, and quota recovery uses its own policy.

The tool persists the absolute deadline, if any. Settings changes and reload do not recompute it or add one to a saved wait without a deadline.
A due deadline goes through the settled continuation dispatcher. It cannot start a turn while Pi is busy, while there are pending messages, or when a safety limit stops the Goal.
External input or a successful `/goal resume` cancels the timer if it arrives first.

## Retry, compaction, and stopped states

Pi owns recovery classification and execution. Goal delegates provider eligibility to the public `isRetryableAssistantError()` helper and overflow eligibility to `isContextOverflow()`.
Native retry eligibility is separate from Goal's waiting policy: an unclassified assistant error can wait without becoming eligible for a Pi retry.
Goal has no positive or negative native retry patterns and does not implement Pi's provider retry loop.
Its unchanged subscription, quota, credit, and billing classifier selects stopped `usage_limited` by default, or scheduled active waiting when `retryUsageLimits` is enabled; it cannot veto recovery accepted by the native helpers.
SDK `auto_retry_start` and `auto_retry_end` notifications are not extension events, so Goal uses public agent and compaction events instead.

- `agent_end` keeps a matching Goal active for native recovery or an unclassified assistant error, cancels ordinary continuation pressure, and records recovery ownership instead of stopping the Goal.
  With quota recovery disabled, a native-ineligible recognized usage limit still selects `usage_limited` immediately.
  With recovery enabled, it retains recovery ownership until settlement before entering a scheduled wait.
  Unknown errors pass the same automatic-response, existing no-progress, token-budget, and helper-availability guards before recovery is recorded.
- Native retries emit `agent_start` without `before_agent_start`; recovery carries the original manual or automatic ownership into that run.
- A final `length` response retains its run origin until Pi confirms compaction recovery through `session_before_compact.willRetry` or an overflow `session_compact_failed` event.
  The same public events are authoritative if they confirm compaction recovery for a matching pending provider error; Goal does not infer that recovery from unknown wording.
  In the currently tested Pi runtime, usage-based silent overflow applies to successful or length-stopped responses, not assistant errors.
  Without native recovery, ordinary length-response continuation remains unchanged.
  A repeated native length failure can emit only `session_compact_failed`, so that event also cancels the pending ordinary continuation.
- Non-retrying threshold compaction preserves a pending provider error until settlement, whether its summary succeeds or fails without cancellation; it cannot turn the error into an ordinary Goal continuation.
  This is separate from failed overflow or length compact-and-retry recovery, which requires a stopped state.
- At settlement, `agent_settled.aborted` takes precedence over the retained failed assistant message and selects `paused`, even when a full session abort during backoff produced no new assistant response.
- `session_compact_failed.aborted` also marks its matching ended run as cancelled, including threshold and overflow compaction. Independent manual compaction has no ended run to pause.
- Otherwise, final recognized usage exhaustion selects stopped `usage_limited` by default, or scheduled active waiting with quota recovery enabled. Remaining provider retry or unclassified-error recovery enters deadline-free waiting while remaining canonically active.
  Pending native-ineligible errors use a distinct `provider_error` kind, so their status does not claim unattempted retries were exhausted.
  Blank or absent error text still waits; any displayed detail is bounded and sanitized.
  Before publication, settlement rechecks current safety limits, budget, and helper availability because native post-run work can change them.
  An explicit wait already accepted before a later non-usage assistant error retains its reason and deadline, unless cancellation or failed compaction recovery requires stopping.
  Recognized usage errors instead follow the configured quota policy.
- Disabled retries or a zero retry budget can still end in quiet waiting without another native retry; only opt-in quota recovery can schedule a later request for a recognized usage limit.
- A non-Goal follow-up wakes the same Goal and preserves its stale-turn guard so the next model run can continue, complete, or wait again.
- Remaining compaction recovery becomes `blocked` because no usable recovery response followed. Explicit `goal_blocked` and other stopped-state transitions remain independent of unknown-error waiting.

Native retry-only cancellation preserves existing active waiting behavior for transient non-usage failures.
The native TUI Escape handler during backoff and RPC `abort_retry` call `abortRetry()`, which emits an SDK retry-end notification but leaves `agent_settled.aborted` false.
Final usage-limit policy still applies: default-off recovery stops as `usage_limited`, while enabled recovery can schedule a later request.
For non-usage errors, Goal uses the same deadline-free wait as provider retry exhaustion, retains Goal identity and managed-run ownership, and sends no extra request.
This is distinct from a full session abort or `/goal pause`, which selects `paused`; no Pi public-API change or private retry event is required.

Native classification replaces Goal's former retry text fallbacks, not its ability to wait.
The published `Connection prematurely closed BEFORE response` fixture and other truncated-stream variants remain native-ineligible, but now preserve the original active waiting and same-ID follow-up behavior.
Mixed quota or authentication wording cannot prevent a native-classified retry; successful native recovery keeps the same Goal active.

The ordinary provider-error policy intentionally also waits for invalid-request, authentication, permission, empty-message, and unrecognized account-limit errors that the existing usage policy does not identify.
It cannot infer a structured error cause from arbitrary provider wording. Pi's native classifiers and Goal's usage-limit policy still use regex; Goal adds no new retry text heuristic.
Waiting can last indefinitely, does not repair the failing request, and retains managed-run and cooperative Workflow Mutex ownership until wake, completion, or explicit cancellation.
External messages can wake a permanently failing request and incur another provider charge; waiting itself creates no deadline, poller, continuation, or provider request.
Ordinary tool-result errors do not independently enter this assistant-error policy.

Provider-error waiting cancels continuation pressure but retains Goal identity and Workflow Mutex ownership.
Stopped transitions cancel current continuation ownership and block stale Goal-owned tool calls.
Successful stopped-state resume rotates the goal id and starts a fresh blocker and safety audit.
Waiting resume preserves the goal id, while clear removes Goal state and stale guards without aborting unrelated work.

## Optional usage-limit recovery

`retryUsageLimits` is a boolean that defaults to `false`; the [settings reference](./settings.md#usage-limit-recovery) owns enablement and operational warnings.
This policy does not change error classification, native retry eligibility, backoff, cancellation, ordinary external waiting, or external-input wake rules.
A final recognized usage error enters tagged active waiting only when enabled and after the native recovery boundary settles; cancellation takes precedence.
It retains the Goal ID, cumulative usage, safety counters, and cooperative workflow ownership.
A managed run stays nonterminal `active`: no terminal `usage_limited` event is emitted and later reopened.
Quiet waiting is excluded from active elapsed time.

### State and dispatch

The existing wait record carries optional `usageLimit` metadata `{ provider, model, api }` and an absolute `resumeAt` deadline.
Old wait records without that metadata remain ordinary waits.
The fallback deadline is 15 minutes after rejection; another direct quota rejection of the scheduled request arranges a new wait.
Successful work returns to normal Goal processing, and other errors retain their existing policies.
Recovery does not call stopped-state `/goal resume`, rotate the Goal ID, or reset the safety epoch.

The existing wait timer requests continuation intent; neither timers nor usage-query callbacks send model prompts directly.
The common settled-idle dispatcher requires the exact session, Goal, generation, workflow ownership, available helpers, remaining budget, applicable safety limits, idle state, and no pending messages.
One due deadline can dispatch at most one recovery request despite repeated settled events or competing callbacks.
Start-boundary ownership checks still protect the non-atomic idle-send race described above.

Pause, clear, edit, replacement, completion, terminal limits, helper loss, session replacement, shutdown, and observed model changes cancel owned timers, pending usage queries, and delivery intent.
A model-scope mismatch stops quota recovery as `usage_limited`; Pi cannot immediately expose every credential change.
Disabling recovery stops pending quota recovery only after the settings change commits; failed saves preserve the previous effective policy.
Enabling it does not restart an old stopped Goal.
Reload restores the persisted absolute deadline without restarting or re-clamping it; overdue deadlines still require the settled-idle gates.
Only Goal-owned state and the chosen deadline persist, not raw usage reports, credentials, or account fingerprints.

### Optional public reset hints

Goal is independently installable and uses only the extension-neutral public [`usage:query:v1` event-bus protocol](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-usage/docs/api/usage-v1.md).
It does not import, require, identify, or inspect another extension.
A missing service leaves the fixed 15-minute fallback in place.
The query uses `refresh: true`, the synchronous response-offer transport, a cancellation signal, and a deadline of at most 15 seconds; it does not create a usage poller or refresh-notification loop.
The request is bound to the session-manager object, session ID, selected model and provider, Goal, and generation.
Callbacks revalidate ownership after asynchronous work and synchronous event publication before changing the deadline.

Only a fresh, valid refresh report for the selected provider can supply a hint.
Public `modelKeys` must match the current model's exact `id` or `name`; Goal does not interpret private bucket IDs or display labels as model scope or window relationships.
Unscoped buckets, including omitted or empty `modelKeys`, leave applicability ambiguous and require fallback.
Among confirmed applicable exhausted buckets, Goal chooses the latest future reset so all confirmed constraints can reset.
Missing or contradictory measurements, ambiguous window relationships, duplicate constraint identities, or missing usable future resets also require fallback.
Absent, unavailable, malformed, stale, rejected, cancelled, or timed-out responses cannot supply a hint.

Protocol `resetsAt` timestamps are Unix epoch milliseconds; `expiresAt` is report cache expiry, not quota reset.
A selected deadline is only a scheduling hint, not proof that allowance has returned or a request-specific `retryAt` guarantee.
Goal does not retain expired reports as authoritative availability evidence.
The current public API cannot always express safe applicability, including for Codex, so neither an installed usage service nor a displayed reset guarantees an actionable hint.

### Recovery accounting

Request ownership, not error text alone, selects the exception.
Only a directly quota-rejected, work-free **scheduled recovery request** is exempt from automatic-work and no-progress increments.
Waiting and read-only usage queries create no model responses.
The first or original rejection, manual requests, successful work, partial work, other errors, and existing native retry work keep their existing accounting.
The exemption does not reset counters, subtract an unrelated earlier response, or bypass already exhausted safety or token limits.
All provider-reported token usage remains counted, including failed-request usage.

Because the unchanged classifier includes billing and credit exhaustion, enabled recovery can wait indefinitely and retain workflow ownership until account-owner action or cancellation.
Recovery requests can incur charges; there is no automatic credit redemption, authentication change, or provider-settings mutation.
Live quota reset, accounting delay, entitlement behavior, and provider-console agreement remain unverified; no live provider traffic was authorized for this change.

## Compaction persistence

Canonical Goal state is stored in `goal-state` session entries. The runtime still writes the full
objective in `goal.text` for every checkpoint. A clear writes `{ goal: null }`. The bounded serializer
is tested but is not connected to the runtime. Enable it only in a separate release after verifying
the published reader-only package.

The reader also accepts a checkpoint that omits `goal.text` and names a full snapshot of the same
unfinished Goal in `objectiveEntryId`. A full snapshot uses its own `goal.text` even if it has a
reference field. The source and checkpoint must be on the same branch. Every Goal checkpoint
between them must refer to the same source and Goal. A clear, completion, or legacy queue state
ends the reference chain. Each entry from the active leaf through the source must have a unique
ID in the session. A parent that appears after its child in the session also invalidates the
reference. An unresolved reference restores no Goal; it does not fall back to an older checkpoint.

Older versions cannot read reference checkpoints. Before switching to one, use a version that
reads references and writes full snapshots to reopen the session on the branch you need or to fork
from the checkpoint you need. On session start, Goal appends a full checkpoint for an unfinished
Goal. It does not rewrite historical checkpoints. Use a compatible reader to revisit a historical
branch point with a reference checkpoint.

Before compaction, the runtime checkpoints active elapsed time and current safety/accounting state.
Automatic compaction retries do not enqueue another Goal turn. Non-retrying manual compaction
creates at most one fresh intent and uses the common idle dispatcher. Old queue metadata in
`goal-state` or legacy `goals-state` entries is inert and never dispatches automatic work.

Goal prompts and compacted context use the same objective trust boundary, stale goal id, full-scope rule, and requirement-by-requirement completion audit.
On idle activation, the first accepted handoff publishes its versioned hidden `goal-contract` at `before_agent_start`, after retained conversation history.
An accepted kickoff or edit while the agent is busy publishes the contract once with `triggerTurn: false`. The queued follow-up claims run ownership at `message_start`; it does not require a new `before_agent_start`.
Pi can defer persistence until after newer output. The contract records its send time, and context projection restores its effective turn-boundary position without splitting tool calls from their results.
Every active or inactive contract explicitly supersedes earlier contracts. Immediate and deferred publication preserve the existing model-visible prefix; historical contracts are not replaced with mutable state.
Failed Goal handoff delivery publishes no contract for that undelivered handoff.
Stopped transitions persist one inactive revision, but terminal Goal tools defer that revision until `turn_end` so Pi first persists the real `goal_complete` or `goal_blocked` tool result.
This ordering prevents a synthetic missing-result fallback from appearing before the inactive contract in later provider input.
The `context` hook supplies one missing current revision after all retained messages as a correctness fallback, and reconciles deferred publication to the turn boundary described above.
Compaction and session restore persist a missing current revision without waking an external wait.
Mutable accounting remains outside the retained provider prompt prefix.
Prompt wording is a guardrail; current files, commands, tests, runtime behavior, and external state remain the completion evidence.

## Usage, elapsed time, and circuit breakers

For each persisted assistant message, accounting prefers a finite non-negative
`usage.totalTokens`. Older or partial records fall back to finite non-negative
`input + output + cacheRead + cacheWrite`, without adding fields already included in those totals.
Goal usage subtracts the branch baseline captured at activation and clamps branch rewinds at zero.

`tool_execution_end` is the earliest reliable in-turn budget boundary because Pi persists the assistant message before this hook.
Budget exhaustion transitions once to `budget_limited`, aborts the current turn, cancels owned continuation and recovery work, blocks stale Goal tools, and releases Workflow Mutex ownership.
It does not inject a wrap-up or schedule another model request; `agent_end` is the no-tool fallback.
Active elapsed time is accumulated only while status is `active` and not waiting, excluding quiet waits, stopped states, shutdown, and offline periods.

Automatic-work safety is separate from the token budget:

- `continuationLimits.automaticTurns` defaults to `25`; explicit `null` selects Unlimited, and `turn_end` counts normal responses from automatic continuations, including tool loops and matching native recovery work.
  Only the work-free scheduled quota-rejection exception above is excluded.
- `continuationLimits.noProgressTurns` defaults to `3`. Repeated empty or normalized-identical
  tool-free automatic runs pause the goal; attempted tool calls reset that heuristic.
- The no-progress fingerprint is fixed-size and stores no raw assistant text.
- Safety state persists across reload and compaction. It resets only at documented successful
  user-control boundaries.

These guards pause rather than infer completion. `goal_complete` remains authoritative because plain
assistant text cannot prove filesystem, test, runtime, PR, rendered, or external requirements.

## Public continuation boundary and remaining limits

Pi exposes `agent_before_settle` as an actionable boundary after recovery and queued work drain.
Handlers can append boundary entries and return `continue: true` for one next model request within
the current run. Pi's current extension guide assigns continuation to that boundary and
notification-only work to `agent_settled`.

Goal still dispatches from `agent_settled` through an idle-gated message send. Its residual send race
belongs to that implementation choice, not an unavoidable absence of a public Pi continuation API.
Moving to `agent_before_settle` would be a separate runtime change that must verify ownership,
recovery, waiting, accounting, cancellation, and exactly-once behavior; this note does not claim that
migration is implemented or verified.

Non-retrying compaction after a successful `stop` response is unchanged by this error-wait policy.
For example, Pi can detect silent overflow from successful-response usage and compact without retrying; a failed summary can leave the Goal active without a new continuation.
This work does not claim that non-error continuation path is repaired.

The existing dispatcher does not reserve an idle turn, add a Goal-aware abort event or queue
priority, or globally schedule every extension. The cooperative Workflow Mutex cannot control
non-participating extensions, and later boundary handlers can override a continuation proposal.

## Verification map

- Settled exactly-once dispatch, pending-message priority, replacement, pause, clear, and lost-start races: `packages/pi-goal/test/goal-continuation.test.ts`.
- Workflow Mutex acquisition, rejection before mutation, restore fallbacks, release, and reacquisition: `packages/pi-goal/test/workflow-mutex.test.ts` and the Goal package lifecycle tests.
- Stable helper-tool schemas and restrictive allowlist behavior: `packages/pi-goal/test/goal-tool-policy.test.ts` and `packages/pi-goal/test/tool-policy.test.ts`.
- Stable leading prompt prefix, immediate and deferred handoff publication, canonical context reinjection, compaction-sensitive Goal contracts, and terminal tool-result ordering: `packages/pi-goal/test/goal-cache-contract.test.ts`.
- Native-helper parity, unsupported premature-close wording, and mixed quota/authentication errors: `packages/pi-goal/test/errors.test.ts`.
- Retry, overflow, compaction, provider-error waiting, wake-up, restored waiting, and stopped-state classification: `packages/pi-goal/test/goal-error-lifecycle.test.ts`.
- Unknown-error equivalence classes, settled-only waiting, unchanged native eligibility, contract preservation, cancellation, safety, supersession, compaction promotion, and reload: `packages/pi-goal/test/goal-unknown-error-waiting.test.ts`.
- Backoff cancellation, final usage policy, length-recovery ownership, replacement/shutdown, and recovery safety limits: `packages/pi-goal/test/goal-native-recovery.test.ts`.
- External-wait deadlines, cleanup, quiet elapsed time, and wake boundaries: `packages/pi-goal/test/goal-wait.test.ts`.
- Managed-run active waiting and later terminal completion: `packages/pi-goal/test/goal-run-protocol.test.ts`.
- Budget exhaustion without a wrap-up or extra model request: `packages/pi-goal/test/goal-budget-lifecycle.test.ts`.
- Usage totals, active time, tool-boundary budgets, and safety epochs: the accounting, budget, safety, persistence, and settings tests under `packages/pi-goal/test/`.
- Real Pi event ordering, native retry attempt counts, disabled/zero retry budgets, backoff cancellation, managed waiting, length and manual compaction, no-progress stopping, automatic tool loops, and bounded pre-aborted cleanup: `packages/pi-goal/test/goal-runtime-smoke.mjs`.
