# Pi Goal settings

[Back to README](../README.md)

Use `/goal` → **Settings…** in the TUI, or edit `<getAgentDir()>/pi-goal.json` (normally `~/.pi/agent/pi-goal.json`) and run `/reload`. Avoid concurrent edits from separate Pi processes.

See the [settings and defaults](../src/settings.ts) and [cost considerations](../README.md#-cost-and-token-budgets) before disabling a safety limit.

## Final report

**Final report** is on by default unless you disabled it.
After `goal_complete` succeeds and Pi becomes idle, Goal requests a separate assistant response in the same session.
This run can incur model charges outside the completed Goal's token and response limits. Pi's native retry settings still apply.
The report cannot run tools. Cancelling it or losing the response does not reopen the Goal or change its managed-run result.
The original tool result remains available. Goal skips the report if the run was aborted, new input or another Goal took priority, or the session changed.

To stop at the tool result, turn off **Final report** or set `finalReport.enabled` to `false`.
This skips only the assistant response. The worker must still submit `goal_complete.evidence`, and all completion checks still run.
The [default report](../templates/report.md) covers **Goal**, **Outcome**, **Changes**, and **Verification**. It adds **Notes** only for relevant limitations, risks, compatibility concerns, or follow-up actions.
To change the layout, choose **Report template** → **Set path…** or specify a Markdown file:

```json
{
  "finalReport": {
    "enabled": true,
    "template": "templates/goal-report.md"
  }
}
```

Relative paths start in the directory containing `pi-goal.json`, not the workspace. Absolute paths and `~/` paths also work.
Choose a file you trust: its contents are sent to the model as formatting guidance when a report is requested.
Choose **Reset to default**, omit `template`, or leave it blank to use the built-in layout.
If the file is missing, unreadable, or empty, Goal warns you and uses the built-in layout.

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

Goal reads the old `completionSummary` setting when `finalReport` is absent. If both exist, the entire `finalReport` object takes precedence. An invalid `finalReport` does not fall back to `completionSummary`.
Loading settings does not change the file. The next successful save writes only `finalReport` for this preference, keeping the effective toggle and template path.
Before downgrading to a version that only reads `completionSummary`, rename `finalReport` back to `completionSummary` so a disabled report stays off.

- Pi Goal no longer restores objectives from `<getAgentDir()>/pi-goal-state.json` (normally `~/.pi/agent/pi-goal-state.json`). Copy any objective you need before starting a Goal or running `/goal clear`. A failed start or `/goal clear` can delete the entry for your working directory.
- If you used the retired `toolVisibility` setting, review your tool allowlist. For allowlists that predate external waiting, add `goal_wait` alongside `goal_complete` and `goal_blocked`.
- If you turn off managed run RPC, keep listening for events from an accepted run. If the session is replaced or shuts down, stop waiting. The run ends without a terminal event.
