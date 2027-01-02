# Codex Compact settings reference

Choose one way to change settings:

1. **TUI:** Run `/codex-compact` and select **Settings**.
2. **JSON:** Edit the global file `<getAgentDir()>/pi-codex-compact.json` (normally `~/.pi/agent/pi-codex-compact.json`), then run `/reload`.

A valid global file overrides the defaults below. There are no project overrides. Menu saves take effect immediately. Pi reads the file at session start and on `/reload`. Keep credentials with Pi and the selected provider.

**If a setting has an invalid value, the extension ignores the entire file and uses the defaults.** For example, `"requestTimeoutMs": 29999` is below the minimum. The extension then uses `"summarize"` for Responses even if you set `"checkpointRecovery": "cancel"`. An invalid file never authorizes native recovery. The extension does not overwrite it.

## Fields and persistence

Use JSON booleans for switches and integers for numeric settings. The ranges below are inclusive.

| Setting | Default | When to change it |
| --- | --- | --- |
| `enabled` | `true` | Keep enabled for checkpoint replay. To stop only background requests, turn off `asyncCompaction`. |
| `protocol` | `"auto"` | Force `"remote-v2"`, `"responses-compact"` or experimental `"context-management"` only if the backend supports it. |
| `apiProfiles` | `{}` | Map [custom API IDs](#custom-apis) to `"codex-responses-v1"`. |
| `asyncCompaction` | `false` | Opt in to [background preparation](#async-compaction) for Remote V2. |
| `modelAsyncCompactThresholdPercent` | `65` | Choose 1–100% of the full context window. |
| `asyncCompactionRootOnly` | `false` | Exclude detected subagents from background preparation. |
| `requestTimeoutMs` | `300000` | [Timeout per stage](#timeouts), in milliseconds (30,000–600,000). |
| `maxRetries` | `2` | Choose 0–2 retries. Use zero to diagnose the first transport failure. |
| `replacementTokenBudget` | `64000` | Allow 8,000–128,000 tokens. Context Management needs room for the entire output after the checkpoint. |
| `notifyOnFallback` | `true` | Keep warnings on so fallback does not hide protocol or permission problems. |
| `checkpointRecovery` | `"summarize"` (Responses only) | Explicitly select `"summarize"` to also allow [native recovery](#checkpoint-recovery), or `"cancel"` to prevent new recovery requests. |

If you cannot save settings:

- **Read-only menu:** Repair the settings file and run `/reload`.
- **Conflicting edit:** Reopen Settings before retrying the save. [Separate processes do not share a write lock](./architecture.md#ownership-and-cancellation).

## Checkpoint recovery

Keep **Remote compaction** on. In **Settings** → **Checkpoint recovery**:

- **Default (Responses only)** means the file or key is missing. Responses routes still use `"summarize"`. Pi-native models do not get a recovered summary, even if one is saved.
- **Summarize** also permits recovery on verified Pi-native models. From the default, press Enter once to save this choice. It applies in all modes, without a first-use prompt.
- **Cancel** prevents new recovery requests. On a native route it also blocks use of a saved summary and cancels compaction to keep the checkpoint.

The equivalent JSON for **Summarize** is:

```json
{
  "checkpointRecovery": "summarize"
}
```

Remove the key and run `/reload` to restore the default. In RPC, `/codex-compact` only reports the settings path. JSON and print modes have no menu.

Choosing a model does not start inference. On first use, recovery can cost an extra request to the issuing provider, store plaintext in the session and send it to another provider. Native summarization can also consume quota. See [Responses fallback risks](../README.md#checkpoint-recovery).

Recovery permission does not authorize dropping the checkpoint's history. Only a confirmed issuer outage (HTTP 503) during [native compaction](./architecture.md#native-handoff) can prompt in the TUI. Keep the checkpoint (first option), or accept visible-only compaction for this attempt. Missing history will not return automatically. RPC, JSON and print modes never prompt and cancel instead. Authentication errors, unknown failures and oversized summaries do not offer this choice.

## Timeouts

On Responses routes, **Request timeout** limits each of these waits, not the entire Pi session:

1. At the automatic threshold, Pi waits for the remaining time on a pending background request, including its final account check. If the result was ready before the threshold, the account check gets one full timeout starting at the threshold. A timeout here discards the result and allows foreground compaction.
2. Foreground compaction gets one timeout for authentication, the remote request and retries. Manual compaction starts here. If a dispatched request times out, **Summarize** can still recover a compatible checkpoint through the same provider. Otherwise, a foreground timeout cancels compaction and preserves history.
3. Same-provider checkpoint recovery gets a separate timeout for authentication, setup and the summary request together. If this timeout expires before the summary request starts, the extension preserves history. If the summary request fails or times out, [Pi-native compaction](../README.md#checkpoint-recovery) can take over.

If all three stages are needed, the extension can wait up to three timeout periods at the automatic threshold (15 minutes by default). Transferring a checkpoint through its issuer uses a single timeout for authentication and transfer.

After a switch to Pi native, the issuer request and authentication share one timeout. The native summary gets a separate timeout. A timeout does not qualify as an outage. The TUI choice stays open until you respond or the operation is cancelled. These limits assume a responsive event loop. They do not cover ordinary Pi-native compaction or other extensions.

Cancelling stops the extension from waiting. It cannot guarantee that an underlying credential read or provider request stops, or prevent charges for a dispatched request.

## Custom APIs

Use `apiProfiles` only if the provider documents Codex Responses compatibility. Use the exact non-built-in API ID. See the [validation rules](../src/settings.ts) for ID restrictions. This example maps the API name `custom-responses` to its profile:

```json
{
  "apiProfiles": {
    "custom-responses": "codex-responses-v1"
  }
}
```

## Async compaction

Enable background requests only if you accept [sending history early and paying for unused work](../README.md#async-compaction). Navigating the session tree can cancel a pending or ready job. If Pi has not claimed it, a later eligible turn can start another billable request.

- **Async threshold:** Choose a percentage of the **full** context window, before subtracting Pi's reserve. Leave time before Pi's own threshold. Use JSON for a value outside the menu presets.
- **Async root only:** Limit background costs with `pi-subagents`. Without `PI_SUBAGENT_DEPTH` from the launcher, the extension cannot distinguish a subagent from the main agent. A normal session fork is not a subagent.

No extra setting is needed for [compressed Codex tool images](./architecture.md#background-preparation). When eligible, preparation opens a separate WebSocket. If the socket fails, the job does not resend the images over HTTP. Pi can still make a separate foreground request at its threshold.

This example sets the threshold to 75% and excludes detected subagents without changing the default protocol:

```json
{
  "asyncCompaction": true,
  "modelAsyncCompactThresholdPercent": 75,
  "asyncCompactionRootOnly": true
}
```

**To stop background requests without losing replay**, set `asyncCompaction` to `false` and keep `enabled` set to `true`. Run `/reload` after manual edits.

### Async decisions

With async enabled, look for `details.asyncDecision` on the session's committed Remote V2 automatic threshold compaction. It records the final decision, not each attempt. If the field is absent, do not infer adoption from usage or checkpoint version alone.

| Code | Meaning |
| --- | --- |
| `ready` | Pi used a background result that was ready at the threshold. |
| `waited` | Pi waited for a pending background result and used it. |
| `foreground_tree` | Tree navigation cancelled an unclaimed job. Further navigation before a replacement starts keeps this reason. |
| `foreground_image` | Compressed tool images required WebSocket, but the extension could not start an isolated job and still selected WebSocket at the threshold. |
| `foreground_budget` | The [estimated context](./architecture.md#background-preparation) did not fit below Pi's reserve boundary. |
| `foreground_pairing` | The snapshot or later messages had an unsuccessful assistant turn or incomplete tool exchange. |
| `foreground_invalid` | The request identity, branch, route or replay checks failed. |
| `foreground_failed` | Preparation (including a background WebSocket attempt) or a required check failed or timed out. |
| `foreground_no_job` | No usable job or more specific reason was available. |

## Relationship to Codex configuration

The names below are for comparison. This extension does **not** read `~/.codex/config.toml`.

| Codex setting | Extension behavior |
| --- | --- |
| `features.async_compaction.enabled` | `asyncCompaction` |
| `features.async_compaction.model_async_compact_threshold_percent` | `modelAsyncCompactThresholdPercent` |
| `features.async_compaction_root_only` | `asyncCompactionRootOnly` |
| `model_auto_compact_token_limit` | Not duplicated. Pi's own compaction threshold remains authoritative. |
| `model_auto_compact_token_limit_scope` | Not supported; Pi extensions do not own Codex's compact-window lineage. |
| `compact_prompt` / `experimental_compact_prompt_file` | Not imported; opaque checkpoints are generated by the server. |
| `features.token_budget` | Not supported; token-budget context reset is a different experimental strategy. |

### Remote V2 routing

In the examined Codex CLI source, Remote V2 uses the resolved Responses route. ChatGPT/Codex OAuth defaults to the Codex backend. API keys default to the OpenAI API. For the same request format on a compatible API-key backend in Pi, set `protocol` to `"remote-v2"`.

Pi's OpenAI ChatGPT token-sharing OAuth is a different grant. Neither an API label nor the Codex CLI source establishes compaction permission for that grant. See [ChatGPT OAuth rejection](../README.md#chatgpt-oauth-rejection).
