# Codex Compact implementation reference

This document describes protocol, replay, and lifecycle details for extension and provider developers. For installation, safe recovery, and operational limits, use the [README](../README.md).

The [Codex mechanism research](./codex-compaction-mechanism.md) records pinned upstream internals and design lessons. It is historical evidence, not the current extension contract.

## Protocol and replay

A custom provider must honor Pi's public `transport: "sse"`, `onPayload`, and injected `fetch` options. An API label or profile alone does not establish backend support for the selected request fields or opaque replay.

In the [checkpoint schema](../src/checkpoint.ts), the model ID records provenance. The backend decides whether another model on the same provider can use the opaque state. Use the persisted summary as the replay boundary so wording changes in later releases do not break old checkpoints.

See [model-switch validation](model-switch-validation.md) for the reproduced failure, regression coverage, and observed cross-model backend compatibility.

### Codex wire verification

For Codex Remote V2, the goal is to reuse the work request's prefix and Pi session ID for cache affinity. Prepending a second system prompt or moving later tool and prompt updates to the front breaks that prefix. After compaction or a repair to checkpoint projection, use the first ordinary request with the new prefix as the baseline.

Pi shares `before_agent_start` prompt options between handlers. A later handler can force a prompt without changing the transcript. Holding the options weakly lets the extension observe that override without retaining the options if startup fails.

For request-only prompt changes during threshold compaction, load the `context_with_system` prompt extension first. Pi or a legacy `context` hook may have folded later updates into the leading prompt. Reapplying those updates can duplicate named sections, so preserving the saved instructions takes priority over prefix reuse. The prompt check cannot account for request-only tool filtering by `prepareLoadout` or later provider payload rewrites.

[Changing transport can change how tool images are encoded](https://developers.openai.com/api/docs/guides/prompt-caching#switching-between-websocket-and-http-with-tool-images) and break prefix reuse. For compressed tool images on the built-in ChatGPT Codex route, prefer WebSocket to avoid this mismatch. The ChatGPT endpoint rejects an explicit `image` parameter over HTTP.

To verify hosted behavior, use an entitled account and a disposable synthetic session. Check
that the server accepts the checkpoint and that continuation uses the retained context. Inspect
cache usage separately; request-prefix equality alone does not prove a cache hit. Do not use
production history for this check.

## Async compaction

Codex can switch to a prepared checkpoint early. [Async compaction in Pi](../README.md#async-compaction) waits for `session_before_compact` with reason `threshold`, no retry and no custom instructions. Pi still publishes the entry and other extensions can veto it.

At an eligible `turn_end`, the extension snapshots the saved branch without waiting for authentication or a provider response. Each session keeps at most one candidate in memory across runs. Appending messages alone does not restart preparation, even after failure. Pi can claim the result once. Waiting respects cancellation and the original request deadline.

Background Remote V2 uses a separate HTTP/SSE stream with one `compaction_trigger`, not the foreground WebSocket. Compressed tool images that require the ChatGPT Codex WebSocket stay in the foreground.

A route key cannot identify an account. Preparation requires a Pi-resolved key or access token, no conflicting authentication base URL, and the expected Responses endpoint. The extension compares the resolved authentication data again before adoption. Leave async off if an adapter can silently change credentials, transport, or image encoding.

Preparation never calls `ctx.compact()`, runs tools, retries user work, transfers checkpoints, or starts a summary. There is no idle timer, separate model, or background Responses Compact or Context Management request.

### Replay boundary

Adoption requires an unchanged branch prefix, model, provider, settings, thinking level, prompt and tools. Edits, new system messages and unmatched tool calls invalidate the candidate. Tree and model switches, menu saves, reload and shutdown cancel it.

The extension estimates the size of the serialized replacement history (including the opaque item), prompt, tools and new messages at four bytes per token. If verification fails or the estimate reaches `contextWindow - reserveTokens`, the normal foreground path handles the full branch without trimming new messages to fit the candidate. OAuth pauses and recovery rules still apply.

With visible messages after the snapshot, Remote V2 writes a v4 checkpoint. `compactedThroughEntryId` marks the last covered entry. `firstKeptEntryId` is the earlier of Pi's cut and the first visible append. Replay verifies Pi's finalized projection and removes only fingerprinted messages covered by the snapshot. For a snapshot through #100 and a branch through #120, a cut at #90 stays at #90; a cut at #110 moves to #101. Either way, #101–120, including tool calls and results, replay once in order outside `replacementHistory`.

Foreground checkpoints and snapshots without visible appends still use v3. Replay supports v1–v4 even with `asyncCompaction` off. Keep `enabled` on. If replay fails, follow [checkpoint recovery](../README.md#checkpoint-recovery).

### Usage and mock trace

Preparation requires `pi.appendUsage()`. The extension records nonzero usage reported by the provider once for the original session, not again on adoption. Cancellation, session changes, process exit or missing provider usage can leave local totals incomplete.

In `test/async-runtime.test.ts`, a mock SSE provider reports 176,799 then 176,800 tokens in a 272,000-token window. A tool loop finishes while the response is held. Pi requests compaction at 258,000 tokens with a 15,000-token reserve. These synthetic counts show overlap, not hosted latency or savings.

| Scenario | Background / foreground compaction requests | Remote V2 wait at Pi's threshold | Reported compaction tokens |
| --- | --- | --- | ---: |
| Off | 0 / 1 | Full foreground request | 41 |
| Ready | 1 / 0 | None | 23 |
| Pending | 1 / 0 | Remainder of original request | 23 |
| No checkpoint returned | 1 / 1 | Remainder, then foreground request | 23 + 41 |

For a hosted comparison, first get the account owner's approval to send synthetic data and consume quota. Use an isolated account with Remote V2 access. Keep the model, conversation and tool load identical with async off and on. Compare the time from Pi's threshold to commit, total usage and replay order. Do not infer a hosted speedup from the mock trace.

## Provider changes

Matching API/profile labels do not establish that providers can decrypt each other's opaque state. Even the same provider ID can point to a different endpoint or account. It is not a cryptographic issuer identity.

Keep the opaque state and issuer credentials out of the target provider's request. With `checkpointRecovery: "summarize"`, a new transfer costs an extra inference request to the issuer. The target receives a lossy **plaintext** summary, not a locally decrypted copy of the original history.

See [provider-switch validation](provider-switch-validation.md) for the observed service failure and live transfer results.

## Compaction ownership

Bookkeeping alone should not cancel compaction. An entry that adds no visible message can still change earlier context, the effective system prompt, or the tools sent to the provider. Judge ownership by the branch and the resulting request inputs, not just the entry type.

## Recovery and native fallback

Pi's native summary generator sees the fallback marker and visible messages, not the history encrypted in the checkpoint. A successful native summary can therefore discard older context. See [Checkpoint recovery](../README.md#checkpoint-recovery) for context-loss, quota, and restoration risks.

## Context Management request and publication

Scope maintenance restrictions to the current request so they do not prevent later work. Ask for a handoff rather than a fixed acknowledgment.

A stream can contain several checkpoints and omit them all from the terminal response. Use completed-item order, not terminal output alone, to identify the latest checkpoint and its suffix. For stateless replay, reasoning in that suffix needs encrypted content, which may arrive only in the terminal response.

Short histories may not cross the server's compaction threshold. Inference can consume quota even without a checkpoint, and recovery or fallback can cost another request.

## Automatic continuation

Limit automatic Context Management continuation to one extra request per original user run, not per retry. Otherwise, compaction during continuation could start a loop. If Pi already retries or dispatches queued work, a second request would duplicate work.

At settlement, a continuation flag alone cannot resume a completed assistant response. The boundary's `pendingMessages` preview includes deferred context-only messages. They can make continuation possible without scheduling a request. Do not treat them as queued work.

Continuation schedules work. It does not detect task completion or guarantee model compliance.

## OAuth rejection state

A pause is temporary, not a cached entitlement decision. The provider may choose the HTTP endpoint during request preparation, so authentication can still run for a paused operation. A WebSocket rejection can arrive before any HTTP endpoint is known. In that case the pause must cover both transports on the configured route.

A rejection cancels the remote subrequest and its adapter retries, not the parent operation needed for checkpoint recovery. When a stream callback detects the rejection, cancellation runs in a microtask so it does not tear down the stream inside its own callback.

Route identity excludes URL credentials and query secrets. Use `/reload` to retry after changing only credentials, headers, the request body, or query parameters other than Azure's `api-version`.

## Pi and Codex ownership boundary

Pi owns the compaction threshold, `/compact`, overflow retry, append-only session tree, and `CompactionEntry` publication. The extension projects replacement history into provider payloads; it does not replace Pi's session machinery.

This is payload replay, not full Codex-core parity. The extension does not reproduce Codex's context-window generations, summary-free token-budget reset, History Notes, `new_context`, exact pre-turn and mid-turn continuation state, pending-input boundary, provider `comp_hash` compatibility checks, request lineage headers, or prompt-cache window identity.

## Codex CLI routing comparison

The examined Codex CLI source uses Remote V2 on its resolved Responses route: ChatGPT/Codex OAuth defaults to the Codex backend, while API keys default to the OpenAI API. Select Remote V2 explicitly to use that request form on a compatible API-key backend. Pi's newer OpenAI ChatGPT token-sharing OAuth is a different grant: neither an API label nor Codex CLI source establishes its compaction permission.
