# Pi Codex Compact architecture

## System context

- **Pi** decides when to compact and which entry to save in its append-only session tree. It also handles overflow retries and delivers pending input.
- **The extension** prepares a replacement for older messages, reconstructs later Responses requests and can recover a summary for a Pi-native model.
- **The backend** creates and interprets the opaque checkpoint. Neither Pi nor the extension can decode it locally.

The extension does not run Codex CLI or implement its context-window lineage, model-directed window changes or summary-free resets.

## Responses adapter contract

A custom provider must honor Pi's `transport: "sse"`, `onPayload` and injected `fetch` options. Context Management and summary recovery also require ordered `onProviderStreamEvent` callbacks. An API label or [profile mapping](./settings.md#custom-apis) does not establish backend support or account permissions.

## Commit and replay

A provider response is only a proposal. Another extension can veto it. **Pi commits the checkpoint** by saving the entry on the active branch.

[Replay](../src/checkpoint-projection.ts) reconstructs the next request without changing the saved transcript:

- Use the summary Pi saved. A session can outlive the extension version that wrote it.
- Replace only the history the checkpoint covers. Include later messages and tool results exactly once.

Even exact replay cannot recover information that compaction omitted. When testing a resumed session, check what the model recalls, not just whether the backend accepts the checkpoint.

### Background preparation

[Async compaction](./settings.md#async-compaction) starts work earlier without changing Pi's threshold. The background request must run independently of the work stream. A route key alone cannot identify an account. Leave async off if an adapter can silently change credentials, transport or image encoding.

The request covers a snapshot, not messages that arrive while it runs. This example shows a candidate that is ready before Pi reaches its threshold.

```mermaid
sequenceDiagram
    participant Pi
    participant Ext as pi-codex-compact
    participant API as Responses backend
    Pi->>Ext: Eligible turn ends
    Ext-->>Pi: Return without waiting for a checkpoint
    par Background preparation
        Ext->>API: Compact the snapshot
        API-->>Ext: Candidate
    and Ordinary work
        Pi->>Pi: Append messages and tool results
    end
    Pi->>Ext: Automatic threshold reached
    alt Candidate still valid
        Ext-->>Pi: Propose the snapshot checkpoint
    else Candidate unusable
        Ext-->>Pi: Use the foreground path
    end
    Note over Pi,Ext: Pi can still reject the proposal
```

**Branch changes.** A `session_tree` event cancels the old job. If Pi had not claimed the pending or ready job, the next eligible `turn_end` can prepare a fresh snapshot. This also applies when navigation preserves the old snapshot boundary and the request identity and prior checkpoint have not changed. Late completions cannot replace the new job. Appending messages after a failure, timeout, claim or veto does not grant a retry. Navigation can incur a second charge even if the first result was ready.

**Tool images.** On ChatGPT Codex Remote V2, a matching model's image compression flag and a projected tool image require WebSocket. A user image alone does not. A context edit can remove the tool image, so recheck after edits.

For background preparation of these images, require the standard ChatGPT endpoint, an image-capable model and the built-in Codex stream. An API-key-only registration, such as the Pi Accounts bridge, still uses that stream. Skip preparation if the runtime lacks WebSocket, the registry cannot verify the adapter, or a replacement provider or injected HTTP transport is in use.

Use a one-request socket without a stream session ID. This prevents the job from borrowing the work socket or switching later work to HTTP after a failure. Preserve the ordinary `prompt_cache_key` in the payload, not the connection headers. Stop the SDK from resending the snapshot on a connection-limit or missing-continuation error, even when it retries independently of `maxRetries`. Refuse an automatic retry over HTTP before transmission. A failed job can still lead to a billable foreground request at Pi's threshold.

**Adoption budget.** Measure the UTF-8 JSON bytes of the replacement history, system prompt, active tools and messages after the snapshot as one array. Require `ceil(bytes / 4) + imageTokens < contextWindow - reserveTokens`. This is an estimate, not a provider token count.

- For built-in OpenAI and Codex Responses adapters without registered overrides, omit top-level `toolResult.details` from the estimate.
- For the verified Codex stream above, including the API-key bridge, use Pi's `estimateTokens()` for later PNG, JPEG, WebP and GIF tool images. Exclude only their base64 data from the byte count. Keep the full byte count for user images, unknown formats and unverified streams.
- Count signatures, tool arguments, text and image metadata. Do not change stored messages, fingerprints, request bytes, replay or size limits.

If Pi reaches the threshold first, the original job timer covers the wait and the final account check. If the job finishes first, it clears that timer. Claiming the ready job starts a new timer for the account check. Either job timeout discards the proposal and permits foreground compaction. Cancelling the Pi operation instead stops the wait without starting fallback.

Foreground authentication and transport share a [deadline](./settings.md#timeouts). A timeout ends the foreground wait but does not revoke ownership. A timeout while the transport loads cancels compaction. After dispatch, a timeout can still lead to same-provider checkpoint recovery. For HTTP, dispatch means calling `fetch`. For WebSocket, it means calling the provider's `stream` method. Neither confirms that the server received the request.

Recovery starts a separate timeout. The summary request gets the time left after authentication and request setup.

Pi does not take the compaction signal for credential reads, so the extension stops waiting on abort and observes late rejections without using late results. Cancelling the operation stops both stages and leaves the active checkpoint intact. See [ADR 0051](https://github.com/narumiruna/pi-extensions/blob/main/docs/adr/0051-pi-codex-compact-async-adoption.md) for the adoption and replay boundary.

### Model and provider changes

The effect of a switch depends on whether Pi has committed the checkpoint:

| When the switch happens | Effect |
| --- | --- |
| During compaction | Changing the model invalidates the work in progress. |
| After commit, same Responses provider and compatible API/profile | The backend decides whether a different model can use the opaque state. |
| After commit, different Responses provider | Matching API and profile labels do not establish compatibility. The issuer can supply a lossy **plaintext** summary to a compatible target. |
| After commit, Pi-native model | Only an explicit `"checkpointRecovery": "summarize"` permits [native handoff](#native-handoff). |

Keep the opaque state and credentials with the issuing provider. Transferring a summary for an ordinary request preserves the original checkpoint for a switch back. Compacting on the new provider can replace it. See the [evidence for both switches in ADR 0050](https://github.com/narumiruna/pi-extensions/blob/main/docs/adr/0050-pi-codex-compact-issuer-boundary.md#evidence).

### Native handoff

Selecting a model alone does not trigger inference. Either an ordinary request (`context_with_system`) or compaction (`session_before_compact`) can need the summary first. Manual, threshold and overflow compaction use the same checks. See [ADR 0053](https://github.com/narumiruna/pi-extensions/blob/main/docs/adr/0053-pi-codex-compact-native-handoff.md).

1. Check the active branch, checkpoint and retained messages. Require the extension to be enabled and [Summarize explicitly saved](./settings.md#checkpoint-recovery) in a valid settings file. Verify the selected model against the registry, even for a saved summary. Directly registered models using APIs such as `anthropic-messages` and `openai-completions` can qualify. A virtual model (`pi-virtual`), missing model or registry mismatch does not.
2. Reuse a `codex-compact:plaintext-v1` entry only if both the compaction entry ID and checkpoint ID match on the active branch. Otherwise ask the issuer to summarize only its checkpoint. Do not send newer work, the current system prompt, tools or custom compaction instructions. This request can incur charges and saves validated plaintext in the session. Discard stale results if ownership or permission changes.
3. For ordinary work, replace the marker with the recovered text in the request only. The model can be on another provider. Never send it the opaque items or issuer credentials. If recovery is not authorized, keep the marker and recent messages. Ordinary work never asks about losing history.
4. For compaction, call Pi's `compact` with a copy of the preparation and no fallback `previousSummary`. Prefix the native summary with the exact recovered text and one blank line. Keep Pi's cut point and retained messages. If the request or combined result cannot safely fit the target context, cancel rather than truncate.

Pi can refresh its prompt cache by resending a captured request without running the ordinary context hook. While the checkpoint is active, the extension asks Pi to stop native cache warming if permission is revoked or the request no longer matches the session, target and recovered text. This applies during a run and while idle.

Issuer recovery stops if authentication redirects to a different base URL. For native summarization, the extension uses Pi's model registry for target authentication and endpoint selection. It cannot forward custom session stream wrappers or other extensions' `before_provider_headers` hooks. The budget is an estimate that includes the prompt, tools, retained messages and reserve, not a guarantee of provider acceptance.

Only Pi can commit the replacement. A failure or veto leaves the checkpoint active. Later native compactions can rewrite the combined summary normally. The prefix preserves what the issuer returned, not every original fact.

**Outage exception:** Only a confirmed HTTP 503 from the issuer can offer visible-only compaction. Authentication failures, timeouts, unknown errors and failed safety checks do not qualify. The TUI offers to keep the checkpoint first. The user must explicitly accept loss for this attempt. Dismissal cancels without another prompt in that run, even after an unrelated settings change. A manual retry can ask again. RPC, JSON and print modes allow authorized recovery but never prompt or accept loss.

After Pi commits a visible-only summary, the old checkpoint is no longer active. Restoring issuer access does not restore omitted history. See [branch and backup recovery](../README.md#checkpoint-recovery).

### Context Management continuation

Apply maintenance restrictions only to the current request so they do not prevent later work. Ask for a handoff rather than a fixed acknowledgment.

A stream can contain several checkpoints even if the terminal response contains none. Use completed-item order to identify the latest checkpoint and the output that follows it. For stateless replay, keep the encrypted content for reasoning in that output. It may arrive only in the terminal response.

Automatic continuation cannot detect task completion or guarantee that the model follows the handoff. An extra request can duplicate work if Pi already has a retry or queued input. Tie continuation to the original user run and a committed automatic Context Management checkpoint. See [ADR 0036](https://github.com/narumiruna/pi-extensions/blob/main/docs/adr/0036-pi-codex-compact-committed-continuation.md).

## Ownership and cancellation

- **[Request ownership](../src/compaction-ownership.ts):** A new branch entry is not enough to detect a change in input. Bookkeeping may leave the input unchanged, while an edit with no new message can change earlier context.
- **Prompt changes:** Pi shares `before_agent_start` prompt options across handlers. A weak reference lets `agent_start` observe a later forced prompt without retaining the options if startup fails.
- **Settings:** Processes do not share a write lock. See [how to retry a conflicting save](./settings.md#fields-and-persistence).

### OAuth rejection

A [route pause](../README.md#chatgpt-oauth-rejection) is not an entitlement decision. Authentication may still be needed to find the HTTP endpoint. A WebSocket rejection can arrive before that endpoint is known, so the pause can affect both transports.

Stop adapter retries without cancelling the parent operation needed for recovery. Deferring cancellation to a microtask avoids tearing down a stream inside its own callback.

## Verifying provider requests

Use an entitled account and a disposable session with synthetic content. Do not use production history. Verify that the server accepts the checkpoint and that the model uses the retained context when it continues.

### Remote V2 and prompt caching

For Codex Remote V2, reuse the ordinary request's prefix and prompt cache key to improve the chance of a cache hit. After compaction or a checkpoint projection repair, use the first ordinary request with the new prefix as the baseline. Inspect cache usage separately. Matching request prefixes do not prove a cache hit.

- **Prompt order:** Do not prepend a second system prompt or move later tool or prompt updates to the front. Both changes break the prefix. For request-only prompt changes during threshold compaction, load the `context_with_system` prompt extension first.
- **Saved instructions:** Pi or a legacy `context` hook may already have folded later updates into the leading prompt. Avoid duplicating named sections. Preserving saved instructions takes priority over prefix reuse.
- **Limits of the check:** A prompt comparison cannot detect request-only tool filtering by `prepareLoadout` or later provider payload rewrites.
- **Tool images:** [Changing transport can change how tool images are encoded](https://developers.openai.com/api/docs/guides/prompt-caching#switching-between-websocket-and-http-with-tool-images) and break prefix reuse. For compressed tool images on the built-in ChatGPT Codex route, prefer WebSocket to avoid this mismatch. The ChatGPT endpoint rejects an explicit `image` parameter over HTTP.

### Async usage and latency

Read [the decision code](./settings.md#async-decisions) on the compaction entry, not the usage entry. The code is optional, is not part of replay and is omitted if it would exceed the checkpoint size limit. A background request can report usage even if Pi never commits its result. A v3 checkpoint can come from either a foreground request or an adopted snapshot with no later visible messages.

The delayed stream in `test/async-runtime.test.ts` demonstrates overlap with ordinary work. It does not measure hosted latency or savings. To compare hosted runs:

1. Get the account owner's approval to send synthetic data and consume quota. Use an isolated account with Remote V2 access.
2. Run the comparison with async compaction off and on. Keep the model, conversation and tool load identical. For the image case, use an image-capable ChatGPT Codex model with compression enabled. Return a synthetic screenshot from a tool before the async threshold, then another one while preparation runs. Confirm ordinary work continues.
3. Check that messages and tool results added after the [snapshot](#background-preparation) replay exactly once and in order, including after reload.
4. Compare the decision, cache reads, total usage and the time from Pi's threshold to checkpoint commit. A ready job should not send a second compaction request. Local totals can be incomplete after cancellation, session changes or process exit, or when the provider omits usage.
