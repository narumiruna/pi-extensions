# Pi Goal settings

[Back to README](../README.md)

Use `/goal` → **Settings…** in the TUI, or edit `<getAgentDir()>/pi-goal.json` (normally `~/.pi/agent/pi-goal.json`) and run `/reload`. Avoid concurrent edits from separate Pi processes.

See the [settings and defaults](../src/settings.ts) and [cost considerations](../README.md#-cost-and-token-budgets) before disabling a safety limit.

## Automatic-work limit

`continuationLimits.automaticTurns` counts model responses, not individual tool calls. The default is 25. For example, with a limit of 2, a new Goal can receive one direct response and two more responses before it pauses. A single response can request several tools.

- Starting a Goal, editing an active Goal, resuming a stopped Goal, or giving new user input resets the counter. For queued steering messages and follow-ups, the counter resets when Pi delivers the message, not when you send it. Only the first response to that request is exempt.
- `/goal resume` while waiting exempts the direct response but keeps the count. Tool loops, automatic continuations, external wake-ups, and native retries do not start a new allowance.
- Notifications without a model response and aborted responses do not count. A scheduled usage-limit retry that the provider rejects again before any work does not count.
- **Unlimited** removes the response limit. The no-progress guard and any token budget still apply.

## Default wait deadline

Use a deadline as a safety net, not a polling interval. The default is five minutes. For long jobs, consider 15 or 30 minutes (`900000` or `1800000` ms). If a reliable completion message will wake the Goal, choose **Off** and omit `resume_after_ms` when calling `goal_wait`.

**Off** applies only to future waits. An existing deadline can still start a paid model turn before the external work finishes. Use `/goal pause` to cancel the current wait.

## Usage-limit recovery

Before enabling **Retry usage limits**, check whether the account owner needs to resolve a billing, credit, or subscription issue.
Recovery can wait indefinitely and make paid requests. It cannot redeem credits or fix an account problem for you.
If the Goal has already stopped, resolve the issue and run `/goal resume`.

A displayed reset time, including one for Codex, does not guarantee that the limit applies to your model or that quota will be available. See the [limits of reset hints](./continuation-lifecycle.md#optional-usage-limit-recovery).

Pi does not report every credential change immediately, so immediate account-switch detection is not guaranteed.

Live quota resets, provider accounting delays, entitlement behavior, and agreement with the provider console remain unverified. No live provider traffic was authorized for the original recovery tests.

## Compatibility

- Pi Goal no longer restores objectives from `<getAgentDir()>/pi-goal-state.json` (normally `~/.pi/agent/pi-goal-state.json`). Copy any objective you need before starting a Goal or running `/goal clear`. A failed start or `/goal clear` can delete the entry for your working directory.
- If you used the retired `toolVisibility` setting, review your tool allowlist. For allowlists that predate external waiting, add `goal_wait` alongside `goal_complete` and `goal_blocked`.
- If you turn off managed run RPC, keep listening for events from an accepted run. If the session is replaced or shuts down, stop waiting. The run ends without a terminal event.
