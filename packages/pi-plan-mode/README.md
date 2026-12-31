# 🧭 pi-plan-mode — Plan Before Pi Edits Code

[![npm](https://img.shields.io/npm/v/@narumitw/pi-plan-mode)](https://www.npmjs.com/package/@narumitw/pi-plan-mode) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Use a Codex-like `/plan` mode to explore a codebase, resolve important questions, and approve an implementation-ready plan before Pi edits files.

## ✨ Features

- Resolve design questions through a questionnaire or free discussion.
- Review the plan before approving edits, or save it for later.
- Choose whether implementation needs the planning conversation or just the approved plan.

## 📦 Install

This release requires Pi 0.80.6 or newer.
Native PowerShell tool support requires Pi 0.84.3 or newer on Windows.

```bash
pi install npm:@narumitw/pi-plan-mode
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-plan-mode
```

Build and try this package locally from the repository root:

```bash
npm --workspace @narumitw/pi-plan-mode run build
pi -e ./packages/pi-plan-mode
```

Install only from sources you trust because Pi extensions run with Pi's permissions.

## 🚀 Quick start

Run `/plan` to start from the menu, or give Pi a planning request directly. For example:

```text
/plan Design a migration from CSV to JSON. Include verification and a rollback strategy.
```

Answer the planner's questions, then review the whole plan before choosing how to implement it. In free discussion, open `/plan` yourself when the plan is ready.

### Starting in Plan mode

To protect project files before the first prompt, set `PI_PLAN_MODE` when you launch Pi:

```bash
PI_PLAN_MODE=1 pi
```

Pi accepts `1`, `true`, `yes`, and `on`, ignoring case and surrounding spaces.
This applies to new sessions, including the first session in a process. Resuming, forking, or reloading keeps the saved mode.
**Start fresh and implement** still runs in Normal mode. After `/new`, protection starts immediately. Pi checks the new session's saved mode before it shows the activation notice on the first prompt.

If Plan mode fails to start or loses a required helper before the first turn starts, Pi blocks the prompt instead of running it in Normal mode. The check stays active across reloads, even if Pi rejected a prompt because authentication failed.
Fix the reported problem and run `/plan start`, or cancel with `/plan exit`. Then resend the prompt.

**Before downgrading:** Do not open a blocked session with a version that predates `PI_PLAN_MODE`. Older versions ignore the startup check and can allow edits. Resolve the block in the current version first, or keep the session closed.

## 💬 Commands

Use `/plan start` to enter Plan mode without sending a prompt. Longer text such as `/plan start a migration` is a prompt.
Choose tools with `/plan tools` **before** starting. Wait for Pi to become idle before changing workflows.
See [command workflows](./docs/command-workflows.md) for tool selection, busy-state recovery, path handling, and export cancellation, and [Security and privacy](#-security-and-privacy) before allowing custom tools.

## 🔒 Security and privacy

Plan mode restricts native edits to a [managed Markdown draft](./docs/command-workflows.md#managed-markdown-drafts) when available. **It is not a sandbox or confidentiality boundary.**

Check which extension supplies each tool: Pi identifies tools by name, and an extension can override a built-in. A visible tool is not necessarily permitted. If another policy hides the Plan helpers, resolve that conflict before starting.
Treat server annotations such as `readOnlyHint` as unverified. Only allow tools you trust. For example, if you need `mcp__docs__read` through `codemode`, select both in `/plan tools`.

Use canonical PowerShell cmdlet names rather than aliases. Keep Git inspections in the current working directory: switching repositories with `git -C` can introduce executable configuration, hooks, filters, signing programs, or lazy-fetch remotes.
See [fixed file lists in `rg`](./docs/settings.md#fixed-file-lists-in-rg) for the supported alternative to general shell expansion.
Tests and builds may still write ignored caches or build artifacts and may execute project-defined hooks; enable or invoke them only when the repository is trusted.
The JSON-only [`safeSubcommands` override](./docs/settings.md#safe-shell-subcommands) trusts a matching command **and its arguments**, not the whole pipeline. This is not a read-only allowlist: trusted arguments can still mutate data or execute code with Pi's permissions. Review the migration guidance before using it.

## 🧭 Planning and implementation

Make sure the tools you need are available before the first model request. If a tool becomes available later, start another workflow to include it.
To use a different structure from the [default Markdown template](./templates/plan.md), specify it in the prompt.

### Questions and review

The Plan widget above the TUI editor starts with two lines. The first shows the phase, editing limit (`Read-only` or `Draft only`), and interaction mode. The second shows `/plan` and the registered interaction shortcut when space permits.
In fullscreen mode, click the widget to expand or collapse it. You can also run `/plan` while idle to expand it and open the menu. During planning, the expanded widget lists allowed tools. A suffix such as `+3` means three more names did not fit.

If the [Plan pane](./docs/settings.md#plan-pane) cannot show the whole plan, a scrollbar and a row range show your reading position. For example, `1–10 / 23` means the first 10 of 23 displayed rows are visible.

In the TUI, use Ctrl+Shift+S (default) while idle or in a questionnaire to switch between questionnaires and free discussion. If the terminal cannot send the shortcut or another binding takes priority, open `/plan` while idle.
**Switching out of a questionnaire discards unfinished answers and notes.** See [interaction switching](./docs/command-workflows.md#questionnaires-and-free-discussion) for RPC and recovery.

Plan mode asks the planner to group independent decisions in one questionnaire. There is no question count limit. If one answer could change a later question, the planner should wait for that answer before asking the next question. Without an interactive TUI or RPC client, the planner should ask in plain text. Your questionnaire preference stays the same. If the answers exceed Pi's tool output limit, [review the omitted answers](./docs/command-workflows.md#questionnaires-and-free-discussion) and send the planner a short summary.

The questionnaire follows Codex's `request_user_input` pattern. For a single question, press `n` to add a note **before** confirming the answer. For multiple questions, use Tab to revisit answers before submitting from Review. If you choose a different answer, Pi asks before deleting a nonempty note. Press Esc at that prompt to keep the original answer and note.
Custom editors can change submission keys or normalize whitespace. Answers and notes can be stored in tool results even when display controls are stripped. On Pi 1.5 or later, supported terminals can show a `question` waiting status during an inline prompt. RPC uses sequential dialogs because it cannot render custom TUI components.

If the planner promises a plan but does not finish it, run `/plan finalize`. Plan mode deliberately does not infer completion from prose. Plan mode can retry once if an interactive questionnaire is available and the planner neither asks nor completes the plan. There is no automatic retry in free discussion or without interactive UI.
For legacy read-only workflows, use one `<proposed_plan>` block with each tag on its own line. For a managed draft, call `plan_mode_complete` alone after all writes finish. In read-only workflows, stopping a parallel batch is best effort.
Review the completed snapshot with `/plan show`, not the live draft.

### Choosing a handoff

With questionnaires enabled, the automatic TUI menu shows the result of each action next to its name and the current Plan reinjection setting above the list.

- **Implement here** keeps the planning conversation and tool calls. The direct route is `/plan implement`.
- **Start fresh and implement** transfers the approved plan without planning messages, tool results, or summaries. The destination still loads its normal `AGENTS.md`, skills, project resources, and extensions.
- **Export plan…** (`/plan export [path]`) is for a standalone Markdown copy. Choose an unused path. Exporting a ready plan ends planning; exporting a saved plan does not clear it.
- **Save for later** (`/plan save`) keeps the plan in this session. Implement or clear it before starting another plan.
- **Stay in Plan mode** keeps the proposal available for revision.
- **Discard plan and exit** ends planning without deleting the conversation.

Before starting fresh, check the destination model and thinking level. Pi 0.80.6–0.82.1 does not expose model scopes to extensions, so the picker can include models outside the session scope.
If the chosen model becomes unavailable or loses authentication after preflight, the destination can continue with its default model.

Choose [Plan reinjection](./docs/settings.md#plan-reinjection) before implementation if you need the exact plan after compaction. Reinjection costs context space. Fresh and saved-plan handoffs need the full plan in the initial prompt when relying on conversation history because they lack a reliable planning conversation.
With **Until manually cleared**, use `/plan exit` when the plan no longer applies. Plan mode does not infer completion from assistant prose. Clearing a plan cannot erase ordinary conversation history or earlier compaction summaries.

### Recovery and non-interactive use

If fresh implementation is unavailable after resuming, reopen `/plan` to give Pi the command context it needs for session replacement.
Resume the source session to inspect or hand off the plan again if you abandon the destination. This is why the handoff deliberately leaves the original plan intact. In-memory sessions have no parent file to link.

If setup cannot confirm Normal mode, resume the parent planning session and retry the handoff there. Otherwise, check the destination editor for the unsent request. Resolve session-save failures before retrying. If a guaranteed plan is already active, send a message to continue, use `/plan exit` to clear it, or resume the parent session.

In print and JSON modes, use `/plan start` or `/plan <prompt>` instead of the interactive menu. Export to a file with `/plan export [path]`, or use `/plan save` and resume in TUI or RPC to show or implement the saved plan. Pi does not provide printable custom-message output or acknowledged extension-triggered turns in those modes.

## 🧱 Cache-stable mode transitions

Stable schemas preserve a cache-eligible prefix but cannot guarantee a hit because provider serialization, cache lifetime, minimum prefix size, implementation details, and session affinity remain external.
Visible helpers do not mean `/plan` is active. In `/tree`, select an adjacent conversation entry instead of an internal transition marker.

Use `thinkingLevel: "inherit"` to avoid a Plan-specific reasoning change. Changing reasoning parameters can prevent provider-side state reuse even when prompts and tool schemas stay stable.

## 🤝 Workflow coexistence

For guaranteed coexistence with Goal, use `@narumitw/pi-goal` `0.53.0` or newer and `@narumitw/pi-plan-mode` `0.52.0` or newer on the [Pi runtime verified for Workflow Mutex v1](https://github.com/narumiruna/pi-extensions/blob/main/docs/api/workflow-mutex-v1.md#required-pi-behavior).

Coordination is cooperative. All participants must use v1 and share the same event bus and session manager. The guarantee does not cover forks, mixed protocol versions, or unverified runtimes.
If a conflict blocks restoration, reload or start a new Plan workflow after the other workflow ends.

## ⚙️ Settings

Run `/plan settings` or edit `<Pi agent directory>/pi-plan-mode.json` (normally `~/.pi/agent/pi-plan-mode.json`). Avoid simultaneous saves from separate Pi processes.

- To change keyboard bindings, distinguish the Plan-mode toggle from the [interaction shortcut](./docs/settings.md#interaction-shortcut). Reload or restart Pi after changing either.
- Turn off [Remember interaction mode](./docs/settings.md#remember-interaction-mode) to always start new Plan workflows with questionnaires.
- [Enable inactive built-in search tools in Pi](./docs/settings.md#enable-inactive-built-in-search-tools-in-pi) before granting them Plan permission.

Read the [settings reference](./docs/settings.md) for all accepted values, tool-policy resolution, reinjection choices, shortcut configuration, shell-override examples, and legacy-file migration.

## 🚧 Limitations

Press **F4** from the main editor to hide or reopen the [Plan pane](./docs/settings.md#plan-pane). Use the shortcut in the floating preview's title to adjust or scroll it without leaving the editor.

Do not open the same persisted session in multiple Pi processes.
Meaningful state changes and writes from Pi or other extensions can still create a branch from an old resume position.
Plan mode does not repair existing branches; use `/tree` to return to the conversation branch if resume shows incomplete history.

## 🔎 Keywords

Pi extension, Pi coding agent, plan mode, Codex-like plan mode, AI coding workflow, read-only planning, implementation plan.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
