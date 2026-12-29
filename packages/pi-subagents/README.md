# 🧩 Pi Subagents — Subagent Jobs with Main-Agent Messaging

[![npm](https://img.shields.io/npm/v/@narumitw/pi-subagents)](https://www.npmjs.com/package/@narumitw/pi-subagents) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Pi Subagents runs Pi jobs in separate child processes and supports authenticated request-response messaging in both directions while each job is active.

## ✨ Features

- Define each child's role in the task and grant only the tools and resources it needs.
- Ask an active child a question without waiting for the job to finish.
- Monitor background jobs and cancel them from `/subagents`.

## 📦 Install

Install from npm:

```bash
pi install npm:@narumitw/pi-subagents
```

Try it for one invocation:

```bash
pi -e npm:@narumitw/pi-subagents
```

To install from a local checkout, clone the repository, install dependencies, build its generated runtime, and install its package directory:

```bash
git clone https://github.com/narumiruna/pi-extensions.git
cd pi-extensions
npm install
npm --workspace @narumitw/pi-subagents run build
pi install ./packages/pi-subagents
```

Build before trying the extension from a local checkout:

```bash
npm --workspace @narumitw/pi-subagents run build
pi --no-extensions -e ./packages/pi-subagents
```

Pi extensions and children with `bash`, `powershell`, `edit`, or `write` execute with your user permissions.
Review the source before installing or invoking the extension.

## 🚀 Quick start

Call `subagent_spawn` with a self-contained task and only the work tools that task needs.
Add a short, non-sensitive `label` to identify the job in the conversation and widget.

```json
{
  "label": "Review retries",
  "task": "Review the retry logic in src/http.ts without editing files.",
  "tools": ["read"]
}
```

After validation, the call returns a `jobId` without waiting for child startup. The job continues in the background.
Continue useful main-agent work until the result is required or a completion arrives.
A completion starts a new main-agent model turn if the main agent is idle.

Use messaging only when needed:

- Call `subagent_send` with `recipient: jobId` to ask an active child a question.
- If `subagent_wait` returns `reason: "subagent_message"`, handle the visible request or response and wait for the job again only when needed.
- Answer a child-originated request by calling `subagent_send` with its `requestId`.

A wait timeout ends the wait, not the job. The completion notification shows the result preview.
Expand tool results and notifications with Pi's `app.tools.expand` binding (`Ctrl+O` by default) to see IDs and full details.
See [Conversation presentation](./docs/conversation-display.md) for tool summaries, notification details, and expansion behavior.

## 💬 Commands

Use `/subagents` to review or cancel current-session jobs. Open `/subagents settings` to change the active job limit and display preferences. In RPC mode, edit the settings file at the displayed path.

## 🖥️ Widget presentation

The TUI widget shows the job label, not live child activity. Without a label, it shows task text even though `subagent_inspect` omits it. For example, with a main-agent thinking level of `high` at spawn:

```text
─ ▾ Subagents · 1 running · 1 queued ───────
▶ Review widget tests · 12s
○ Audit settings · thinking: medium · queued
```

Treat model and thinking labels as spawn-time differences, not confirmation of the child's current configuration.

In fullscreen mode, click the widget to collapse it or the separator to reopen it. For keyboard access, choose **Job rows** or **Counts only** in `/subagents settings`. To hide one task, remove its row in the manager. Hiding a row does not cancel the job or suppress completion messages. Use **Restore job rows** to undo removal.

Under **Switch to counts**, choose **On next message** to switch when Pi starts processing the next user message.

Choose **After next reply** to wait for a successful reply. This excludes a run already in preparation. A later run started by an extension counts if it processes a user message, including a queued follow-up. Custom messages alone, errors, and aborted replies leave the reply rule pending.

Manual context compaction is not a reply. Tree navigation keeps **After next reply** only if the active jobs are unchanged. Elapsed time does not count as a change. Replies on the new branch count even while Subagents waits for settings to save. In hosts that do not report the end of maintenance in time, the widget may wait one extra reply.

## 🛠️ Tools

Set an execution timeout on the job itself if you need a deadline. Timing out or cancelling a wait does not cancel the job or message request. Use `subagent_cancel` to stop the job.

Keep messages short. Requests and responses reserve space for their protocol envelopes so accepted content fits Pi's 50 KiB and 2,000-line model-text bounds.

See [`docs/tools.md`](./docs/tools.md) for the concise schema reference, [`docs/attachments.md`](./docs/attachments.md) for attachment validation, and [`docs/messaging.md`](./docs/messaging.md) for messaging behavior.

## ⚙️ Settings

In `/subagents settings`, use **Saved preferences** for future sessions and **This session** for temporary display changes. Preview sample jobs without starting work. Saved preferences take effect immediately; Escape does not undo them.

**Max active jobs** counts queued and running jobs together. Lowering the limit does not stop existing jobs. Wait for the count to drop below the limit before spawning another job.

For manual changes, edit `<getAgentDir()>/pi-subagents.json` (normally `~/.pi/agent/pi-subagents.json`) and reload between jobs. Avoid simultaneous edits from separate Pi processes; they do not share a file lock. Repair malformed JSON before saving through the UI.

### Child Pi executable

For a standalone runtime without a core `package.json`, such as pi-rust, set `piExecutablePath` in your user `pi-subagents.json` and run `/reload`. This setting is JSON-only.

```json
{
  "piExecutablePath": {
    "linux": "/home/user/.local/bin/pi",
    "darwin": "/opt/homebrew/bin/pi",
    "win32": "C:\\Program Files\\Pi\\pi.exe"
  }
}
```

Use the absolute path to a trusted Pi-compatible executable, not a shell command. Do not add arguments or use `~`.
Only the entry for the current `process.platform` applies. It overrides the child executable for every Pi runtime that shares this settings file on that platform.
If the field or platform entry is absent, subagents use the loaded Pi core as before. If the entry is invalid or the executable cannot start, the launch fails without trying another executable.

On Linux with pi-rust 0.12.45, leave the child on the default QuickJS runtime. To use Node for the parent only, start it with `pi --extension-runtime node`. Forcing Node for the child caused the readiness check to time out in testing.

## ⚙️ Job configuration

The task should state the child's role, objective, scope, constraints, and expected result.
For reusable delegation policy, you can create your own project skill under `.pi/skills/<your-skill>/SKILL.md` or global skill under `~/.pi/agent/skills/<your-skill>/SKILL.md`.
Choose its name, trigger, tool policy, task format, and verification workflow for your use case.
The package intentionally registers and publishes no skill; the repository-only [`using-pi-subagents` example](https://github.com/narumiruna/pi-extensions/tree/main/packages/pi-subagents/skills/using-pi-subagents) is an optional starting point.

Specify both `provider` and `model` to avoid combining an override with an inherited ID:

```ts
{ task: "Review the parser without changing files.", tools: ["read", "grep"], provider: "openai", model: "gpt-5.5" }
```

Use `subagent_wait` to check for model selection failures after receiving a `jobId`.
Unlisted custom IDs previously accepted by Pi's CLI now fail; register the exact model in Pi's `models.json` or attach a trusted extension that registers it in the child.
See [Model selection](./docs/tools.md#model-selection) for exact matching, error timing, and virtual-model behavior.

Select work tools explicitly. Omitting `tools` or passing `[]` grants no core work tools.
If older calls relied on the read-only default, pass `tools: ["read", "grep", "find", "ls"]` explicitly.
See [Tools](./docs/tools.md#subagent_spawn) for argument validation, failure timing, and upgrade guidance.

For example, `tools: ["read", "grep", "codemode"]` enables scripted read and search operations without shell or file-mutation tools. Pi's codemode `models` API can also send data to providers and incur costs using child-visible credentials.

Use `mcpServers` to let a job connect to named Pi MCP servers. For example, if `docs` is already configured:

```ts
{ task: "Find the retry policy in the docs.", mcpServers: ["docs"], tools: ["codemode"] }
```

Select only trusted MCP servers authorized for the task; their tools can send data or modify external systems, and the child does not inherit the main session's permission checks. See [MCP server selection](./docs/tools.md#mcp-server-selection).

The optional `skills` list attaches local Pi skills through progressive disclosure without injecting their full bodies or adding tools.
Every attached skill path must contain at least one loadable skill, every non-ignored declared skill must load successfully, and skill names must be unique across attachments.

Use `extensions` to attach trusted local extensions. To load a provider without initially exposing its tools, give the extension an empty `tools` list. The parent checks requested tools against their attachments before the child model receives the task.

Attachments must be existing local paths, not npm, Git, or URL sources.
Project-local attachments and resources resolved from their packages require project trust, including paths that symlink into the project.
Outside the Pi Accounts integration, parent-only extension providers require an attachment that registers them in the child.
Pi Subagents never forwards a process-local runtime API key such as a parent-only `--api-key`. Use stored or inherited environment credentials, or a verified Pi Accounts selection.

See [Attachment behavior](./docs/attachments.md) for detailed path checks, package preflight, tool ownership, and resource limits.

### Named accounts

With Pi Accounts loaded in the parent, choose an account with `/accounts` or `PI_ACCOUNT` and call `subagent_spawn` as usual.
Upgrade both packages together. This integration is not available in `pi-accounts` 0.54.16 or `pi-subagents` 4.3.5.
Do not run older writers concurrently. Stop all processes sharing the account file before downgrading.

The job keeps the verified selection for its **target provider** at admission, even if the parent switches accounts while the job is queued.
The child reads its own credentials from the shared Pi Accounts file. Do not attach Pi Accounts or put account details in the task.

The parent can finish an OAuth refresh even if the child is cancelled or times out. Replacing or removing the account blocks the next chat request, not one already in flight.
Check the parent selection and spawn a new job rather than retrying with a different login.
See [Account selection](./docs/tools.md#account-selection) for failure timing and [Pi Accounts companion](./docs/attachments.md#pi-accounts-companion) for trust and privacy limits.

## 🔄 Messaging, lifecycle, and retention

Once delivery starts, cancelling a main-agent request may not stop it from reaching the child. If an incoming request interrupts a child's wait, the child can wait again for the original answer.

Finish or record important work before reloading, switching sessions, or exiting Pi. Jobs, messages, and retained results do not survive those changes.

See [Messaging and lifecycle](./docs/messaging.md) for delivery, retry, retention, and shutdown details.

## 🔀 Migrating from 2.x

Version 3.0 replaces the previous orchestration runtime.
It does not migrate legacy settings, persisted jobs, retained conversations, or recovery state.
Finish or record any required work before upgrading, then start a fresh Pi session so stored calls do not request removed tool names.
Use these replacements where the new job model supports the previous intent:

| Previous interface | Version 3 interface |
| --- | --- |
| `subagent` or `subagent_spawn` | `subagent_spawn` |
| `subagent_await` | `subagent_wait` |
| `subagent_inspect` | `subagent_inspect` |
| `subagent_manage` cancellation | `subagent_cancel` |
| Child-to-main questions | Child `subagent_send` and `subagent_wait`, plus main `subagent_send` |
| Running main-to-child questions | Main and child `subagent_send` |

The version 3 `subagent_send` contracts are not compatible with the legacy retained-agent follow-up tool of the same name.
The current `/subagents` manager provides job metadata, cancellation, and widget preferences; it does not restore the legacy management workflows or settings.
Legacy retained follow-ups, `subagent_mailbox`, `subagent_consult`, custom agent catalogs, advanced orchestration, alternate transports, trust-aware cwd policy, and extension-owned worktrees have no direct replacement.
Describe the child's specialization in `task` and grant only the required work tools through `tools`.

## 🔒 Security and privacy

The selected work tools run in the current working directory.
Selecting tools limits the initial loadout, not filesystem access: read tools can inspect files available to the user account.
Selecting `bash`, `powershell`, `edit`, or `write` permits workspace mutation with the Pi process environment and user permissions.

Messages enter the receiving agent's model context. Treat child requests and responses as untrusted content, not user authorization for writes, shell commands, credential access, or other privileged actions. A main-agent request cannot grant new tools to a child.

An attached skill contributes model instructions and may direct already selected tools to bundled helpers.
An attached extension is fully privileged executable code with the child process's user permissions, can run during factory and lifecycle hooks, can alter prompts or tool behavior, and can change active tools after startup.
Its requested tool list controls the initial provider-visible loadout but is not an operating-system sandbox.
Canonical attachment paths appear on the child's command line.
Attached code and model output remain untrusted and can disclose paths they can access, so attach only code you trust.

Labels, tasks, repository context, requests, responses, and inspected file content may be sent to the selected model provider. Session history can include task, message, and result previews.
Parallel writers require disjoint ownership or workspace isolation outside this extension.
Verify child claims against the actual diff and deterministic checks.

## 🔎 Keywords

Pi, subagents, delegation, subagent jobs, least privilege, main-agent messaging, cancellation, job lifecycle.

## 📄 License

[MIT](./LICENSE)
