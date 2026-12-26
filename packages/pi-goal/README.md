# 🎯 pi-goal — Keep Pi Working Toward a Goal

[![npm](https://img.shields.io/npm/v/@narumitw/pi-goal)](https://www.npmjs.com/package/@narumitw/pi-goal) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Give Pi one objective to finish and verify.

## ✨ Features

- Carry an implementation past the planning stage.
- Keep debugging until you can verify the fix.
- Run refactors that need multiple tool cycles, including tests, linting, or type checks.

## 📦 Install

Requires Pi `0.80.6` or newer.

```bash
pi install npm:@narumitw/pi-goal
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-goal
```

Build and try this package locally from the repository root:

```bash
npm --workspace @narumitw/pi-goal run build
pi -e ./packages/pi-goal
```

Pi extensions run with your user permissions.
Goal mode can start repeated paid model turns and edit the current workspace, so review its limits and source before installing it.

## 🚀 Quick start

Give Pi the objective and the checks you want it to run. For example:

```text
/goal --tokens 100k Fix the bug, add a regression test, and run the full test suite.
```

Review progress with `/goal` in the TUI. The worker must describe what it completed and how it checked the result in `goal_complete.evidence`.
Check the underlying files or test results: the worker’s statement alone is not proof.

A trusted extension can [verify completion](./docs/verification-hook.md) before the Goal ends.
If it finds missing work, Pi returns its feedback to the agent. If verification fails, the Goal pauses.
Without a verifier, only the built-in checks run. A verifier that calls a model can incur separate charges.

The `/goal` menu uses Pi TUI Kit to edit objectives and the automatic-work response limit.
By default, **Shift+Enter** adds a line and **Ctrl+G** opens Pi’s configured external editor.
Returning from that editor only updates the draft. Press **Enter** in Pi to submit, or **Esc** or **Ctrl+C** to discard it.
On all platforms, use an editor command that waits until you finish editing. The dialog reads and removes the temporary file when the command exits. On Windows, use an `.exe` instead of a `.cmd` or `.bat` wrapper. If launch fails, the dialog keeps the draft without trying another editor.
Confirm before replacing a Goal, editing an active Goal, or lowering the limit enough to pause it immediately.
If the opening prompt fails after you submit, Pi Goal restores the previous Goal or clears a new one, even if the menu has closed. It does not undo a newer Goal or a restored session.

Automatic continuations and wait deadlines send the model a hidden Goal message.
They do not add a user prompt to the session or trigger the `input` hook.
Starting, editing, or explicitly resuming a Goal still uses the normal prompt path.

**The final assistant report after `goal_complete` can incur charges outside the Goal budget.**
To stop at the tool result, turn off **Final report** in `/goal` → **Settings…**. The worker must still provide evidence.
You can also [choose a Markdown template](./docs/settings.md#final-report).

- [Command syntax](./src/command.ts) and [tool parameters](./src/tools.ts)
- [Settings and usage-limit recovery](./docs/settings.md)
- [Continuation and downgrade constraints](./docs/continuation-lifecycle.md)

## 🎯 Goal status

The footer shows elapsed working time (`active 5m`) or the remaining token budget (`1.5k tok left`).
`token limit` means the budget is exhausted. If a call exceeds it, the footer shows the excess (`200 tok over`).
`usage limit` refers to the provider's quota, not the Goal budget.

A normal pause shows `paused`. A safety pause shows `paused · stalled` for no progress or `paused auto 25/25` for the automatic response limit.
If you raise or remove that limit after the pause, `paused prev limit` means the Goal is still paused.
Open `/goal` to see the detailed counters.

## 💰 Cost and token budgets

Starting a Goal, editing an active Goal, or resuming can incur charges.
For tighter control, lower the [automatic-work limit](./docs/settings.md#automatic-work-limit) or set a token budget with `/goal --tokens`.
Be careful with **Unlimited**: tool loops can consume many tokens.

**Neither limit is a spending cap.** The provider reports usage when a call finishes, so the final call can exceed the token budget.
Pi estimates cost from reported usage and model pricing, not your billing balance.
Costs vary with context size, output length, cache use, and provider rates.
A stable request prefix makes reuse possible, but the provider decides what to cache and how to bill it.

When checking [token accounting](./src/accounting.ts), avoid double-counting: `reasoning` is part of `output`, and `cacheWrite1h` is part of `cacheWrite`.

## ⏳ External waiting

Arrange a wake message before calling `goal_wait` instead of repeatedly sleeping or polling logs.
Call `goal_wait` alone, after the tool that arranges the wake-up has finished.
For long jobs, [set a longer deadline or turn it off](./docs/settings.md#default-wait-deadline).
Pi does not identify the sending extension, so check the external state again after a wake-up.

In Codemode, have the model call `goal_wait`, `goal_complete`, and `goal_blocked` directly, not from a script.

A Goal can wait indefinitely after a provider error.
Fix authentication, permissions, or invalid input before waking the Goal: a follow-up can repeat the failure and incur another charge.
After context overflow, retrying without corrective compaction can send the same oversized request again.

To pause the Goal, use `/goal pause` or abort the entire run.
Escape during retry backoff and RPC `abort_retry` cancel only the retry.
Pi has separate settings for provider retries and compaction recovery.

## 🤝 Workflow coexistence

For guaranteed coexistence with Plan mode, use `@narumitw/pi-goal` `0.53.0` or newer and `@narumitw/pi-plan-mode` `0.52.0` or newer on the [Pi runtime verified for Workflow Mutex v1](https://github.com/narumiruna/pi-extensions/blob/main/docs/api/workflow-mutex-v1.md#required-pi-behavior).

All participants must use v1 and share the same event bus and session manager.
The guarantee does not cover unverified runtimes, forks, or mixed protocol versions.
Coordination is cooperative: unrelated extensions and processes can still edit the workspace.

## 🤝 Managed run RPC

Set `rpc.enabled` to `true` only for trusted extensions that need to manage a Goal without driving `/goal`. The protocol does not authenticate or sandbox installed extensions.

The [managed-run protocol](./src/run-protocol.ts) is intentionally unversioned. It replaces `pi-goal:rpc:start`, `pi-goal:rpc:pause`, request-scoped start replies, and the global `pi-goal:state` broadcast.

1. Generate a session-unique `runId`, preferably a UUID. It identifies the run, not the caller. Without a valid ID there is no safe reply channel.
2. Subscribe to `pi-goal:event:${runId}` before emitting `pi-goal:start`. Wait for a terminal event, not the return of `emit()`. Only `complete` means success. Its `summary` field contains the worker’s evidence, not the final report.
3. Handle errors by `code`, not the diagnostic `message`. If the session is replaced or shuts down, stop waiting for a terminal event. Clean up subscriptions when the run or session ends.

## 🔎 Keywords

Pi extension, Pi coding agent, goal mode, autonomous coding agent, AI agent workflow, task completion, agent loop, verification, TypeScript Pi package.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
