# Pi Subagents tools

## `subagent_spawn`

| Parameter | Type | Required | Constraint / default |
| --- | --- | --- | --- |
| `task` | `string` | Yes | Self-contained task, up to 50 KiB of UTF-8 text. |
| `label` | `string` | No | Short display name, 1–80 Unicode code points. Must contain visible text after removing terminal controls and normalizing whitespace. |
| `provider` | `string` | No | Exact provider ID; defaults to the main agent's effective provider at spawn time. |
| `model` | `string` | No | Exact model ID within the selected provider; defaults independently to the main agent's effective model ID at spawn time. |
| `tools` | `string[]` | No | Exact Pi core tool names or `codemode`; omission and `[]` both select no core work tools. |
| `mcpServers` | `string[]` | No | Up to 32 exact names of configured Pi MCP servers; omission and `[]` both leave MCP off. |
| `skills` | `string[]` | No | Up to 16 local skill files or directories; Pi uses progressive disclosure. |
| `extensions` | `{ path: string; tools: string[] }[]` | No | Up to 16 trusted local extensions and their initially selected tools. |
| `thinkingLevel` | `string` | No | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`; defaults to the main agent's level. |
| `timeout` | `number` | No | Seconds; `> 0` through `2,147,483.647`; no default. |

Starts one job and returns its `jobId` without waiting for child startup. The child always receives `subagent_send` and `subagent_wait`. See [Startup and first spawn](./design-principles.md#startup-and-first-spawn) for when the parent loads the launcher.

Use a distinct, non-sensitive `label` such as `"Review retries"`. It does not replace `task` in the child prompt or `jobId` in later calls. If omitted, the conversation can show a task excerpt. [Inspect](#subagent_inspect) uses a job number instead.

Queued and running jobs share a per-session limit of 8 by default. Change it to an integer from 1 to 32 with **Max active jobs** in `/subagents settings`. Saving applies the limit immediately and keeps it for future sessions. At or above the limit, `subagent_spawn` rejects new jobs. Lowering the limit does not cancel existing jobs.

Select `codemode` explicitly with the other required tools, for example `tools: ["read", "grep", "codemode"]`.
Pi's built-in codemode extension runs scripts against the child's callable tools, including `subagent_send` and `subagent_wait`; automatic resource discovery stays disabled.
Codemode also exposes Pi's classifier and image model API using child-visible credentials; these calls can send data to providers and incur costs.
Tool names must be nonempty and at most 128 characters. Both `tools` and `extensions[].tools` reject commas, control characters, wildcards, and a leading `+` or `-`; these fields are not Pi CLI patterns or modifiers.
Malformed names, communication names in `tools`, and conflicting tool selections throw before job admission.
A valid name that is absent, inactive, or registered by an extension instead of Pi core fails the admitted job before sending the task to the child model. Use `subagent_wait` to see the error.
Extension and MCP tools do not become core tools merely because the parent can use them.

**Upgrade:** Pass `tools: ["read", "grep", "find", "ls"]` explicitly to keep the previous read-only default. Reload the extension or start a fresh Pi session to load the new fixed schema. The schema stays the same across ordinary turns and different job selections.

Skills do not add tools or inject their entire bodies. An extension's `tools` list selects its initial tools; use an empty list for provider or lifecycle behavior only. An attached extension runs trusted code with full child-process permissions, not in a sandbox.

Attachments must be existing local paths. Every non-ignored declared skill must load successfully, each skill name must be unique, and each skill path must contain at least one loadable Pi skill. Missing or misattributed extension tools fail before the child model receives the task. See [Attachment behavior](./attachments.md) for validation, trust, limits, provider credentials, and startup failures.

### MCP server selection

Select exact, case-sensitive server names from Pi’s user `mcp.json` or a trusted project’s `.pi/mcp.json`. Each name may contain 1–128 letters, digits, underscores, or hyphens. The child reads the files at startup. A trusted project may replace a user server with the same name or override only its `enabled`, `exposure`, and `toolExposure` fields. The child does not inherit servers registered in the parent process or connect extra servers registered by attached extensions through Pi’s MCP API.

A missing, disabled, malformed, or conflicting selection fails the job before any selected server connects or the task reaches a model. Inspect the job with `subagent_wait`, and use `pi mcp list` from the relevant project to check native Pi configuration. The child has no `/mcp` management command; configure and sign in with Pi before spawning. The child starts its selected connections at the first prompt and uses Pi’s standard connection and shutdown behavior. Reachability and authentication are checked by Pi when the connection opens, not by spawn validation.

Direct tools are available to the model according to the configured exposure. Add `tools: ["codemode"]` to call tools with `codemode` or `deferred` exposure; selecting a server does not add codemode or `tool_search`. Hidden tools remain unavailable. Pi owns the model-visible changes when direct tool declarations or MCP server summaries change after connection or discovery.

### Model selection

Each omitted field inherits independently from one effective parent-model snapshot after attachment preflight, before account verification. Supplying only `provider` keeps the parent's model ID; it never selects the new provider's default. Supplying only `model` keeps the parent's provider. Supplying both fields does not require a selected parent model. Later parent changes do not alter the admitted pair.

IDs are literal and case-sensitive. No trimming, aliases, fuzzy matches, combined provider/model syntax, thinking suffixes, or default fallback are applied. `/` and `:` remain part of a legitimate model ID. Listed IDs that differ only by case or contain provider-like prefixes select their exact entries, not Pi CLI pattern matches. Empty, whitespace-only, non-string, or control-containing values are rejected rather than inherited.

Only the child checks model registration and availability. Every job requires the exact pair to be a registered, available chat model in that child. The parent's model list does not limit the selection. Image and classifier models cannot run a subagent. Without a named account binding, virtual chat models are supported when the child independently registers the same selection; parent-only routing state is not inherited. A trusted attached extension can register the pair before the child's readiness check.

The parent validates arguments, session state, attachments, and credential portability before job admission. These errors throw from `subagent_spawn`. Model registration and availability errors occur in the child after `subagent_spawn` returns a `jobId`; the job fails without sending its task to any model. Use `subagent_wait` to read the failure. Availability checks use Pi's current provider authentication and model filtering, not the remote service's entitlement checks; a later provider request can still fail. `thinkingLevel` remains a separate parameter and Pi clamps it to the selected model's capabilities.

**Compatibility:** unlisted custom model IDs that Pi's CLI previously accepted now fail, including inherited IDs. Add an exact chat-model entry to Pi's `models.json` or attach a trusted extension that registers it in the child. Reload the extension or start a new session after upgrading so the model receives the new fixed tool schema; per-job choices do not change that schema during ordinary turns.

### Account selection

There is no account parameter. With compatible Pi Accounts loaded, `subagent_spawn` checks the parent session's selection for the resolved provider, including a `PI_ACCOUNT` override. It does not choose the new-session default or copy the account from another provider.

- **Before admission:** A loaded `/accounts` command without a compatible response, an unverified selection, or a conflicting runtime key rejects the call. With no Pi Accounts integration, an unmanaged provider, or Pi's built-in login, the usual credential checks still apply.
- **After admission:** A job bound to a named account keeps it even while queued. The child checks it before and after exact model selection. If the check fails, the job stops before the task reaches a model.
- **During work:** The child checks again for each chat request. Normal OAuth refresh preserves the binding. Removing or replacing the account, even under the same name, blocks the next request without cancelling one already in flight. The job never switches to a replacement or default login.

Use `subagent_wait` to see a failure after admission. Verify the parent's account and start a new job. See [Pi Accounts companion](./attachments.md#pi-accounts-companion) for loading and trust requirements.

## `subagent_inspect`

No parameters. Returns privacy-filtered retained-job metadata without task text, output, selected tools, attachment paths, account bindings, credentials, or messages.
The [conversation view](./conversation-display.md) uses separate display data for job labels, durations, and known failure categories. The result JSON does not include this display data.

## `subagent_cancel`

| Parameter | Type | Required | Constraint / default |
| --- | --- | --- | --- |
| `jobId` | `string` | Yes | Job ID returned by `subagent_spawn`. |

Cancels a queued or running job; repeating the call is safe.

## `subagent_wait`

### Main agent

| Parameter | Type | Required | Constraint / default |
| --- | --- | --- | --- |
| `jobId` | `string` | Yes | Job ID to wait for. |
| `timeout` | `number` | No | Seconds; `> 0` through `2,147,483.647`; no default. |

Returns the job result, or returns early with `reason: "subagent_message"` when a child request or response arrives. A wait timeout does not cancel the job.

### Subagent

| Parameter | Type | Required | Constraint / default |
| --- | --- | --- | --- |
| `requestId` | `string` | Yes | Request ID returned by a child-originated `subagent_send`. |
| `timeout` | `number` | No | Seconds; `> 0` through `2,147,483.647`; no default. |

Returns the main agent's response as plain text. A timeout, cancellation, or incoming main-agent request throws and stops only this wait; the original request remains active and can be waited on again.

## `subagent_send`

Main and child processes receive separate tool definitions.

### Main agent

| Parameter | Type | Required | Constraint / default |
| --- | --- | --- | --- |
| `recipient` | `string` | Conditional | Active job ID for a new request. |
| `requestId` | `string` | Conditional | Pending child request to answer. |
| `message` | `string` | Yes | Plain text, up to 48 KiB of UTF-8 text and 1,992 lines. |

Provide exactly one of `recipient` (new request) or `requestId` (response).

### Subagent

| Parameter | Type | Required | Constraint / default |
| --- | --- | --- | --- |
| `requestId` | `string` | No | Pending main-agent request to answer; omit to start a request. |
| `message` | `string` | Yes | Plain text, up to 48 KiB of UTF-8 text and 1,992 lines. |

A new request returns a `requestId` for an optional `subagent_wait` call. A successful send or response returns `{ requestId, accepted, duplicate }`.

See [Messaging and lifecycle](./messaging.md) for delivery, cancellation, retry, and response behavior.
