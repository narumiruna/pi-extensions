# ADR: Restrict opaque checkpoint replay to the issuing provider

## Status

Implemented in `060a96f79`.

## Context

A model ID was too restrictive as a replay check: the extension rejected
a [model switch](#model-switch) before the backend could evaluate the checkpoint.
Checking only the Responses API and profile was too permissive: after a
[provider switch](#provider-switch), the target received an opaque item it
could not read. A shared request format does not imply shared access to
encrypted state.

## Decision

Require the issuing provider ID and a compatible API and profile for direct
replay of a committed checkpoint. Keep `modelId` as provenance, not a replay
restriction. Record the selected model on the next opaque checkpoint.

For a different provider with a compatible API and profile, transfer only
a validated plaintext summary. Resolve the issuing model and credentials
independently. Never put the issuer's opaque item or credentials in the
target request. If a new transfer is needed but disabled, unavailable or
unsuccessful, stop the request and preserve the branch.

## Consequences

A provider ID is a guard, not proof of identity. Changing the endpoint or
account behind the same ID can still make a checkpoint unreadable.
A new transfer costs an issuer inference request, stores plaintext in the
session and can lose information. Local decryption is not a fallback.

See the [transfer flow](../../packages/pi-codex-compact/docs/architecture.md#model-and-provider-changes)
and [provider-switch regressions](../../packages/pi-codex-compact/test/provider-switch.test.ts).

## Evidence

The October 18, 2026, tests used Pi 1.3.0, the fixes to `pi-codex-compact`
0.56.1 and synthetic conversations. These results apply to the tested models,
providers and accounts, not to every backend with the same API or profile.

### Model switch

Before `92f0fa5ab`, switching models omitted the checkpoint from ordinary
requests and cancelled repeated compaction. With the fix, two models on the
same Responses backend could replay each other's Remote V2 checkpoints:

1. Model A (`gpt-6.1-sol`) compacted a conversation containing an assistant-only
   fact, `VIOLET-5831`. Model B (`gpt-6-astra`) recalled it and the new marker
   `CONTINUITY-2048`, then compacted again.
2. After reload, model A recalled both values from model B's checkpoint.

The model names are normalized labels. Neither the questions nor the retained
plaintext supplied the old fact. The original message and the first recall
were outside the retained window before the second compaction. Neither
compaction fell back to a native summary.

### Provider switch

A custom Responses provider and Pi's built-in `openai` provider both used
`openai-responses` and `openai-responses-v1`. OpenAI returned HTTP 400
(`invalid_encrypted_content`) for the custom provider's checkpoint. The item
ID in the error matched the saved checkpoint.

With `060a96f79`, the independently authenticated issuer supplied a plaintext
summary. OpenAI recalled both values and reused the summary after reload
without another issuer request. The inspected post-reload payload contained
the plaintext fact and no `compaction` item. Recall also succeeded after
compacting with OpenAI selected, reloading and switching back.

Exact recall of two values does not imply lossless transfer. Separate checks
on two saved sessions used a mock issuer, made no external requests and left
the sessions unchanged. They verified routing and projection, not recovery
of the original conversations.
