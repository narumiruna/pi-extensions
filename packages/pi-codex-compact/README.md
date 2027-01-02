# 🗜️ pi-codex-compact — Use Codex Remote Compaction in Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-codex-compact)](https://www.npmjs.com/package/@narumitw/pi-codex-compact) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Use Responses compaction in Pi to replace older conversation context with an opaque server-generated checkpoint.
Pi still controls when compaction takes effect.

## ✨ Features

- Use remote compaction with Pi's automatic compaction or built-in `/compact`.
- Opt in to [async compaction](#async-compaction) to prepare a Remote V2 checkpoint while work continues.
- Continue work from a checkpoint on a compatible Responses backend.
- Carry a recovered summary into Pi's first native compaction after a model switch.
- Choose between a lossy summary and preserving history when remote compaction fails after a checkpoint.

## 📦 Install

Install persistently from npm:

```bash
pi install npm:@narumitw/pi-codex-compact
```

Try the published package without installing:

```bash
pi -e npm:@narumitw/pi-codex-compact
```

Try a local checkout from the repository root:

```bash
npm --workspace @narumitw/pi-codex-compact run build
pi -e ./packages/pi-codex-compact
```

Do not load a global npm installation and the local workspace at the same time.

Pi extensions run with your user permissions. Review third-party extension source before installing it.

## 🚀 Quick start

1. Sign in through Pi's built-in OpenAI, OpenAI Codex, or Azure OpenAI provider.
2. Select a model using `openai-codex-responses`, `openai-responses`, or `azure-openai-responses`.
3. Work normally or run `/compact` to compact the session manually.

Signing in does not guarantee compaction permission; see [ChatGPT OAuth rejection](#chatgpt-oauth-rejection) if the backend refuses the operation.

In the TUI, run `/codex-compact` to inspect the route or select **Compact now**. Closing the menu does not compact the session or undo saved settings.

<a id="-settings"></a>

## ⚙️ Settings

Use `/codex-compact` → **Settings**, or edit the global JSON file at `<getAgentDir()>/pi-codex-compact.json` (normally `~/.pi/agent/pi-codex-compact.json`).

For example, select Remote V2 explicitly on a compatible backend:

```json
{
  "protocol": "remote-v2"
}
```

Run `/reload` after manual edits or repairs. See the [settings reference](./docs/settings.md) for protocols, custom APIs and recovery. This extension does not read Codex's `~/.codex/config.toml`.

## ✅ Requirements and compatibility

For remote compaction, you need compatible Pi peer APIs, working provider credentials, and a backend that supports both the selected compaction protocol and opaque checkpoint replay.
The model must use a built-in Responses API or a custom API explicitly mapped through `apiProfiles`.
The provider adapter must support [Pi's Responses request options](./docs/architecture.md#responses-adapter-contract).

For a custom API, map its exact non-built-in label to `"codex-responses-v1"` in `apiProfiles`. This declares compatibility with Codex request fields and replay; it does not test the backend.
Built-in adapter tests cover request plumbing, not backend support or hosted entitlement. A custom provider or proxy remains responsible for its routing, authentication, and payload transforms.

Keep access to the issuing provider and the authorized API/profile for opaque replay. With summary recovery enabled, [switching to a compatible provider](./docs/architecture.md#model-and-provider-changes) can transfer a lossy **plaintext** summary. Each new transfer requires an extra inference request to the issuer.

### Async compaction

Async compaction is **off by default**. It sends conversation history early to reduce the wait at Pi's automatic compaction threshold. **Even discarded requests can consume quota or incur charges.** A separate foreground request can cost extra. There is no guarantee of a cache hit, lower cost, or zero wait.

Turn on **Async compaction** in `/codex-compact` → **Settings**, or use this JSON and run `/reload`:

```json
{
  "enabled": true,
  "protocol": "auto",
  "asyncCompaction": true
}
```

With Pi's automatic compaction enabled, preparation can start at [65% of the full context window](./docs/settings.md#async-compaction). Routing does not change: `auto` selects Remote V2 for `openai-codex-responses`. For `openai-responses`, select `remote-v2` explicitly on a compatible backend. Azure and custom API labels are not eligible for background requests.

On the built-in ChatGPT Codex route, compressed tool images can now use a separate, short-lived WebSocket for background preparation. Ordinary work keeps its own connection. If the extension cannot verify [the adapter and image handling](./docs/architecture.md#background-preparation), Pi can still wait for foreground compaction. A socket failure can cost an extra request.

If tree navigation cancels an unclaimed job, the next eligible turn can start a new request on the selected branch. **Both requests can consume quota.** Navigation itself does not start a request.

At its threshold, Pi waits before sending the next model request. A pending job keeps its original deadline. If the job finished before the threshold, the final account check gets its own [request timeout](./docs/settings.md#timeouts). Foreground compaction can still take additional time.

If the extension cannot verify [request isolation, authentication identity, image handling, or replay safety](./docs/architecture.md#background-preparation), it skips preparation or discards the result. Normal foreground and [checkpoint recovery](#checkpoint-recovery) rules apply. Manual `/compact` and overflow handling stay in the foreground.

To check what happened, read [`details.asyncDecision`](./docs/settings.md#async-decisions) on the committed compaction entry. `ready` and `waited` mean Pi used the background result. A `foreground_` code explains why Pi used a separate request. Background usage alone does not prove adoption.

To stop preparation, turn off **Async compaction**, not **Remote compaction**. If Pi adopts a snapshot after new messages arrive, it saves a v4 checkpoint so those messages replay once in order. Older versions without v4 support cannot replay these sessions.

### Experimental Context Management

For a backend supporting [server-side compaction](https://developers.openai.com/api/docs/guides/compaction), choose **Context Management (experimental)** in `/codex-compact` → **Settings** → **Protocol**. This is opt-in and consumes the active route's quota or API usage.

This route was verified with Pi's **OpenAI → Sign in with ChatGPT**, `gpt-5.5`, and streaming `api.openai.com/v1/responses`: a checkpoint recovered an assistant-only synthetic fact without the original plaintext. This does not establish support for other accounts, models, Azure, Codex, or proxies.

Compaction makes a separate inference request for a work handoff. Very short histories may not meet the server's 1,024-token threshold. Even without a checkpoint, inference can consume quota. Recovery or fallback can cost another request.

After successful automatic compaction during a user run, work can continue without another user message. If Pi has no retry or work queued, the extension can start one extra work request per run. Unlike the maintenance request, it can **use tools and execute actions**. Budget for extra quota and check for repeated or unfinished work. Other extensions can override continuation.

To stop new Context Management attempts, select `auto` or another protocol while leaving the extension enabled for replay. Existing checkpoints are not rewritten and can contain older maintenance instructions or `OK` output. Older package versions do not understand Context Management checkpoints; retain a supporting version for these sessions.

### ChatGPT OAuth rejection

Pi's **OpenAI → Sign in with ChatGPT** route at `api.openai.com` is distinct from the legacy **OpenAI Codex** route at `chatgpt.com/backend-api/codex`. Permission on one does not establish permission on the other. General compaction API documentation also does not establish OAuth permission.

A backend can reject an operation with:

```text
code=hardened_oauth_rule_missing
type=rejected_by_hardened_oauth_boundary
message=This ChatPass credential is not authorized for the requested operation.
```

A rejection can pause that operation for the session route without blocking compatible checkpoint replay. Switching between WebSocket and SSE does not clear a route pause. See [checkpoint recovery](#checkpoint-recovery). The menu's route is not an entitlement check, and forcing Remote V2 is not a verified workaround.

`/reload` or a new session clears the pause, not the underlying permission issue. Use `/reload` to retry after changing only credentials, headers, the request body, or query parameters other than Azure's `api-version`.

Re-login or upgrading Pi is not a guaranteed remedy. See OpenAI's [inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) and [errors and recovery](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery) guidance, plus [how route pauses work](./docs/architecture.md#oauth-rejection).

**Turning Remote compaction off also disables opaque checkpoint replay.** Do this only for sessions that do not need an existing checkpoint. Otherwise, leave the extension enabled and use recovery; disabling it exposes only the fallback marker and recent messages.

### Checkpoint recovery

**Switching to a Pi-native model?** Keep **Remote compaction** on. In `/codex-compact` → **Settings** → **Checkpoint recovery**, choose **Summarize**. With **Default (Responses only)** or **Cancel**, the new model sees only a marker and recent messages. Compaction stops to preserve the checkpoint.

With [explicit permission](./docs/settings.md#checkpoint-recovery), the first request or compaction on a verified model tries to recover the summary automatically. Selecting a model alone makes no request. Recovery can cost extra, stores **plaintext** in the session and can send it to another provider. The summary can omit facts.

Pi puts the recovered text unchanged before its first native summary. If the two summaries do not fit, compaction stops. Only a confirmed issuer outage (HTTP 503) during compaction can prompt in the TUI:

1. **Cancel and keep the checkpoint** (default).
2. **Compact visible messages only** for this attempt. If Pi saves this summary, **omitted history will not return automatically**.

RPC, JSON and print modes can recover but never prompt or accept this loss. If native compaction stops, switch back to the issuing provider or retry after fixing the problem. See [native handoff limits](./docs/architecture.md#native-handoff).

**On a Responses route**, failure before the first checkpoint can fall back to Pi. After a checkpoint, both **Default (Responses only)** and **Summarize** allow a summary request through the compatible provider. If same-provider recovery fails, Pi can still compact visible messages and **lose older context**. Both requests can consume quota. **Cancel** prevents a new recovery request or native fallback and can leave a context-limit turn blocked.

**If verification fails or Pi already saved a visible-only summary**, use `/tree` to branch before the earliest required checkpoint. Decline optional branch summarization and compact the saved transcript on that branch. The abandoned branch stays unchanged. If the transcript is missing, restore a backup. The extension cannot decode opaque history locally.

Hosted recovery after remote failure or a switch to Pi native remains unverified. Adapter tests check requests and publication, not hosted recall.

## 🔒 Security and privacy

Remote compaction sends conversation context and the system prompt to the configured Responses backend. Depending on the protocol and provider, requests can include active tool schemas. Session data can include retained user content or generated output alongside the encrypted checkpoint.

## 🚧 Limitations

- Backend compaction contracts and OAuth restrictions can change independently; keep backups of important sessions.
- The package does not reproduce Codex core's context-window lineage, previous-model fallback, exact pre-turn ordering, or exact mid-turn model-session ownership.
- Codex Remote V2 reuses recorded tool declarations. Without a leading system message, Pi’s active tool metadata omits `constrainedSampling`.
- Rolling back the extension does not restore active context after a lossy summary. Use `/tree` or restore a backup.
- Avoid editing settings from multiple Pi processes at once. Saves are not locked across processes.

## 📊 Benchmark

The benchmark compares full context, Pi-native summaries, and Remote V2. Equal nominal token settings do not imply equal information capacity. Exploratory evidence is not held out.

Preview the exploratory diagnostic without a provider request:

```bash
npm run benchmark:codex-compact
```

Live runs require `--live`, cost/privacy review, OpenAI Codex OAuth, and Remote V2 entitlement. See the [benchmark guide](https://github.com/narumiruna/pi-extensions/tree/main/packages/pi-codex-compact/benchmark) for methodology, archived v2/v3 evidence, and consumed seeds that cannot be reused for confirmation.

## 🧪 Development

From the repository root:

```bash
npm --workspace @narumitw/pi-codex-compact run check
npm test
npm run package:pack -- codex-compact
```

See the architecture guide for [checkpoint replay](./docs/architecture.md#commit-and-replay) and [provider verification](./docs/architecture.md#verifying-provider-requests).

## 🔎 Keywords

Pi extension, OpenAI Codex, ChatGPT OAuth, Azure OpenAI, Responses API, remote compaction, context management, opaque checkpoint.

## 📄 License

[MIT](LICENSE)
