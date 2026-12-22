# Codex Compact settings reference

Use `/codex-compact` → **Settings** in TUI mode, or edit `<getAgentDir()>/pi-codex-compact.json` manually and reload Pi. The normal path is `~/.pi/agent/pi-codex-compact.json`. This file is global-only: there are no project overrides or extension-specific environment-variable overrides. Effective settings are defaults with recognized user-file fields applied. Pi and the selected provider own credentials.

An absent file uses defaults without creating a file. Save only the fields you need to change. For example, this opts a compatible custom API into Responses compaction:

```json
{
  "apiProfiles": {
    "custom-responses": "codex-responses-v1"
  }
}
```

## Fields and persistence

| Setting | Default | Accepted values | Behavior | Recommendation |
| --- | ---: | --- | --- | --- |
| `enabled` | `true` | Boolean | Attempt remote compaction and replay compatible opaque checkpoints. | Keep enabled when a session needs an existing checkpoint; disabling it also disables replay. |
| `protocol` | `"auto"` | `"auto"`, `"remote-v2"`, `"responses-compact"`, or `"context-management"` | Select by API or force one remote protocol. | Keep `auto` for existing routing; explicitly select experimental Context Management only on a compatible backend. |
| `asyncCompaction` | `false` | Boolean | Prepare a Remote V2 checkpoint before Pi needs it. Requires `enabled` and Pi automatic compaction. | Enable only if you accept sending history early and paying for unused requests. |
| `modelAsyncCompactThresholdPercent` | `65` | Integer from 1 to 100 | Start preparation at this percentage of the full context window. Validated even when off. | Leave time before Pi's own threshold. |
| `asyncCompactionRootOnly` | `false` | Boolean | Exclude detected subagents from background compaction. | Set to `true` to limit background usage with `pi-subagents`. |
| `apiProfiles` | `{}` | Object mapping a custom API id to `"codex-responses-v1"` | Explicitly opts a non-built-in API into Codex-compatible request fields and replay. | Leave empty unless the provider documents Codex Responses compatibility. |
| `requestTimeoutMs` | `300000` | Integer from 30,000 to 600,000 ms | Bound one extension-owned remote request. | Keep five minutes; increase only for a consistently slow connection. |
| `maxRetries` | `2` | Integer from 0 to 2 | Retry transient provider transport failures before Pi fallback. | Keep two; use zero when diagnosing the first failure. |
| `replacementTokenBudget` | `64000` | Integer from 8,000 to 128,000 tokens | Bound approximate retained user-message text; for Context Management, bound serialized post-checkpoint output instead. | Keep 64K. Context Management fails closed rather than truncating an oversized suffix. |
| `notifyOnFallback` | `true` | Boolean | Warn on remote failure and unsuccessful checkpoint recovery. | Keep enabled so silent fallback does not hide protocol or entitlement problems. |
| `checkpointRecovery` | `"summarize"` | `"summarize"` or `"cancel"` | After remote failure with a valid compatible checkpoint, try a normal inference summary; request failure falls back to Pi native and may lose opaque-only older context. Cancel avoids recovery and native fallback. Integrity failures and cancellation still cancel. | Use `summarize` to prioritize progress, accepting possible context loss and quota for recovery plus native summarization; use `cancel` to preserve the checkpoint without summary quota. |

Missing fields use defaults.
Settings reload on every `session_start`, including `/reload`, resume, and fork.
Menu writes apply immediately, preserve unknown JSON fields, serialize within the current Pi process, and use a final conflict check plus same-directory atomic rename.
On Unix, temporary files use mode `0600`.

Malformed, invalid, oversized, or symlinked settings files remain unchanged.
Defaults stay active, and the menu remains read-only until the file is fixed and Pi is reloaded.
Separate Pi processes do not share a mutation lock; a detected concurrent edit is rejected so the user can reopen Settings and retry.

API profile keys must be non-empty custom API IDs of at most 256 characters, with no whitespace or control characters. Built-in API IDs and `__proto__`, `constructor`, or `prototype` are not accepted. The only profile value is `"codex-responses-v1"`.

## Async compaction

For example, to start at 75% and exclude detected subagents without changing the default protocol:

```json
{
  "asyncCompaction": true,
  "modelAsyncCompactThresholdPercent": 75,
  "asyncCompactionRootOnly": true
}
```

Only `"asyncCompaction": true` opts in. **Async threshold** offers presets and the current JSON value. Use JSON for other integers. **Async root only** treats an unset `PI_SUBAGENT_DEPTH` or the string `"0"` as root. A normal session fork is not a subagent. Launchers that omit this signal cannot be distinguished from the main agent.

After a completed turn, the extension checks `tokens * 100 >= contextWindow * percent`, not the rounded display percentage. At 65% of 272,000 tokens, preparation can start at 176,800, without first subtracting `reserveTokens`. The extension skips preparation if usage is unknown or Pi compaction is already due. Neither threshold changes to accommodate the other. Pi still applies any model-specific reserve.

Background requests use the existing `requestTimeoutMs` and `maxRetries`. To discard a pending result and stop preparation, set `asyncCompaction` to `false` and keep `enabled` set to `true` for replay. Run `/reload` after manual edits. See [compatible routes and costs](../README.md#async-compaction).

## Relationship to Codex configuration

This extension does **not** read `~/.codex/config.toml`.

| Codex setting | Extension behavior |
| --- | --- |
| `features.remote_compaction_v2` | Conceptually corresponds to `protocol: "remote-v2"`; it is not imported. |
| `features.async_compaction.enabled` | `asyncCompaction` |
| `features.async_compaction.model_async_compact_threshold_percent` | `modelAsyncCompactThresholdPercent` |
| `features.async_compaction_root_only` | `asyncCompactionRootOnly` |
| `model_auto_compact_token_limit` | Not duplicated. Pi's own compaction threshold remains authoritative. |
| `model_auto_compact_token_limit_scope` | Not supported; Pi extensions do not own Codex's compact-window lineage. |
| `compact_prompt` / `experimental_compact_prompt_file` | Not imported; opaque checkpoints are generated by the server. |
| `features.token_budget` | Not supported; token-budget context reset is a different experimental strategy. |

See the [README](../README.md#-settings) for first-use instructions and [implementation reference](./implementation.md) for protocol and replay details.
