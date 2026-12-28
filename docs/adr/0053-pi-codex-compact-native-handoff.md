# ADR: Carry a recovered checkpoint summary into the first Pi-native compaction

## Status

Accepted for [#2415](https://github.com/narumiruna/pi-extensions/issues/2415).
Use on-demand recovery (A4) and copy the recovered summary once (B1).
Defer automatic recovery after fallback (C3).

## Context

After a switch from a Responses provider to a model that uses Pi-native
compaction, the new model cannot read the opaque checkpoint. In tests for
#2415, `pi-codex-compact` cancelled manual, threshold and overflow compaction
on that branch. Simply letting Pi proceed would leave it with a fallback
marker and recent messages, not the history inside the checkpoint.

Pi can compact before the first request to the new model. Even if a request
comes first, adding a summary to that request does not add it to Pi's saved
compaction. Both paths need the same recovery decision.

## Decision

```mermaid
flowchart TD
    Start["Compaction needed"] --> Compatible{"Is the checkpoint compatible?"}
    Compatible -->|Yes| Existing["Keep existing behavior"]
    Compatible -->|No| Policy{"checkpointRecovery"}
    Policy -->|cancel| Cancel["Cancel and keep the checkpoint"]
    Policy -->|summarize| Recover["Try to recover the prior summary"]
    Recover -->|Recovered and both summaries fit| Carry["Prepend the recovered text to Pi's native summary"]
    Recover -->|Temporary outage and lossy fallback allowed| Fallback["Warn the user, then let Pi compact only visible messages"]
    Recover -->|Otherwise| Cancel
```

### A4: Recover on demand

Resolve the checkpoint when either `context_with_system` or
`session_before_compact` first needs it. Selecting a model alone must not
trigger a paid request. Keep the [issuer boundary](./0050-pi-codex-compact-issuer-boundary.md)
for direct replay and leave transfers between compatible Responses routes
unchanged.

- With `checkpointRecovery` set to `cancel`, do not request recovery or
  replace the checkpoint with a native summary.
- With `checkpointRecovery` set to `summarize`, verify that the target may
  receive plaintext. Reuse a saved summary only if both the entry ID and
  checkpoint ID match on the active branch. If no summary matches and the
  user permits an issuer request, ask the issuer to summarize only its
  checkpoint. Never send newer work to the issuer or its opaque data or
  credentials to the target.

Use the recovered text in ordinary requests without replacing the checkpoint.
Recheck the session, branch and model after waiting for recovery. If the
checkpoint cannot be validated or ownership changes, discard the result and
cancel compaction. Do not treat a failed safety check as a provider outage.

### B1: Copy the recovered summary once

Have Pi summarize the visible messages without the fallback marker. Prefix
that result with the recovered text, unchanged, separated by a blank line.
This prevents the target summarizer from dropping recovered facts during the
handoff. Keep Pi's cut point and retained messages. If the combined result
does not fit, cancel compaction rather than truncate either summary.

Return the proposal to Pi. Only a successful commit replaces the active
checkpoint. A veto leaves it intact. Later native compactions can summarize
the combined text normally; do not keep adding the prefix.

If the issuer is temporarily unavailable, check whether the user permits
lossy fallback. If permitted, warn that older history will be missing and
let Pi compact only the visible messages. Otherwise, cancel compaction and
preserve the checkpoint.

## Consequences

A new recovery request can consume quota and stores plaintext in the session
on success. Copying that text preserves what the issuer returned, not every
fact in the original conversation. It also uses more context than asking the
target model to rewrite both summaries together.

### C3: Defer automatic recovery after fallback

After Pi commits a visible-only summary, the old checkpoint can still exist
in the session, but Pi uses the new summary. Restoring access to the issuer
does not automatically bring the missing history back.

C3 would store a reference to the old checkpoint with the new summary, carry
it across compactions and restarts, and clear it only after Pi commits a
summary that includes the recovered text. This would require persistent
branch state, renewed authorization checks and potentially paid retries.
Defer that complexity unless users need automatic recovery after a successful
fallback. A4 and B1 require no new setting or pending recovery record.

### Recovery safeguards

An entry that claims the checkpoint format can contain opaque history
even if its version is unknown or its data is invalid. Do not treat it
as a native summary. Verify projection and ownership before permitting
lossy fallback. Recovery uses ordinary inference, not a second compaction
protocol. Release request resources before the caller decides whether
to fall back.
