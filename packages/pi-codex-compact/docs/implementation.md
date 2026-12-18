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

Route identity excludes URL credentials and query secrets. Use `/reload` to retry after changing only credentials, headers, the request body, or query parameters other than Azure's `api-version`.

## Pi and Codex ownership boundary

Pi owns the compaction threshold, `/compact`, overflow retry, append-only session tree, and `CompactionEntry` publication. The extension projects replacement history into provider payloads; it does not replace Pi's session machinery.

This is payload replay, not full Codex-core parity. The extension does not reproduce Codex's context-window generations, summary-free token-budget reset, exact pre-turn and mid-turn continuation state, pending-input boundary, provider `comp_hash` compatibility checks, request lineage headers, or prompt-cache window identity.

## Codex CLI routing comparison

The examined Codex CLI source uses Remote V2 on its resolved Responses route: ChatGPT/Codex OAuth defaults to the Codex backend, while API keys default to the OpenAI API. Select Remote V2 explicitly to use that request form on a compatible API-key backend. Pi's newer OpenAI ChatGPT token-sharing OAuth is a different grant: neither an API label nor Codex CLI source establishes its compaction permission.
