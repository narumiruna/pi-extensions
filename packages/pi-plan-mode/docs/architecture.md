# pi-plan-mode architecture

## System context

`pi-plan-mode` runs inside Pi. It guides the model during planning, checks tool calls, and holds the completed plan for review. **Completing a plan does not start implementation.** The user chooses whether to send an implementation request to Pi in the current session or a new one.

## Components and boundaries

[`plan-mode.ts`](../src/plan-mode.ts) registers `/plan`, the Plan helpers, and Pi event handlers. It uses the same [`PlanModeState`](../src/state.ts) to build model instructions, check permissions, and update the UI. A tool can appear in the model's tool list even when Plan mode blocks the call.

```mermaid
flowchart TB
    User["User"] -->|/plan or shortcut| Core["plan-mode.ts<br/>Coordinator"]
    Pi["Pi runtime"] -->|Session and agent events| Core
    Branch[("Session branch")] <-->|Save and restore| Core
    Core -->|Context hook| Context["Mode, interaction<br/>and draft rules"]
    Core -->|tool_call| Policy["Workflow owner<br/>and tool policy"]
    Core -->|State changes| UI["Widget, pane<br/>and menus"]
    Context -->|Add instructions| Request["Model request"]
    Policy -->|Allow or block| Tools["Pi tools and<br/>Plan helpers"]
    UI -->|User choice| Actions["Revise, save,<br/>export or implement"]
```

- **Model instructions.** The `context_with_system` or `context` hook reconciles the [mode](../src/mode-contract.ts), [interaction](../src/interaction-coordinator.ts), and [draft](../src/draft-contract.ts) instructions with the current request. Switching between questionnaires and free discussion changes how `plan_mode_question` works, not which files the model can edit.
- **Tool calls.** On entry, the coordinator acquires the session's [workflow mutex](../src/workflow-mutex.ts) and checks that both Plan helpers are active. The first model request freezes the workflow's allowed tool names. The `tool_call` hook checks ownership and applies the [tool policy](../src/tool-policy.ts) and [availability rules](../src/tool-availability.ts) at call time. These checks are not a filesystem sandbox.
- **Review.** The [widget](../src/presentation.ts) shows workflow status. The [Plan pane](../src/plan-pane.ts) replaces the draft preview with the completed snapshot. The [action controller](../src/plan-action-controller.ts) routes menu choices back to the coordinator.

## Key flows

### From a managed draft to review

A new workflow with automatic tool selection can use a [managed Markdown draft](./command-workflows.md#managed-markdown-drafts) if Pi's native `read`, `write`, and `edit` tools are active and directly available, and the extension can create a private draft directory. Pi executes the edits. The [draft controller](../src/plan-draft.ts) tracks unfinished writes and reads the file again at completion instead of trusting the preview.

```mermaid
sequenceDiagram
    participant Pi as Pi runtime
    participant Plan as plan-mode.ts
    participant Draft as Draft controller
    participant Branch as Session branch
    Pi->>Plan: First model request in Plan mode
    Plan->>Draft: Bind the workflow's draft path
    Plan->>Branch: Save draft ID
    loop Edits
        Pi->>Plan: tool_call for write or edit
        Plan->>Draft: Verify the exact path and track the call ID
        Plan-->>Pi: Allow the matching call
        Note over Pi: Pi edits the file
        Pi->>Plan: tool_execution_end (success)
        Plan->>Draft: Finish tracking and refresh the TUI preview
    end
    Pi->>Plan: plan_mode_complete({}) alone
    Plan->>Draft: Request a validated snapshot
    alt Pending write or invalid file
        Draft-->>Plan: Reject completion
        Plan-->>Pi: Error, still in Plan mode
    else Valid snapshot
        Draft-->>Plan: Markdown read from disk
        Plan->>Branch: Save snapshot
        Plan-->>Pi: Return the plan for review
    end
```

Without a managed draft, [`plan_mode_complete`](../src/completion-tool.ts) takes the Markdown in `plan`. Only read-only workflows accept a valid legacy `<proposed_plan>` block at `agent_end` as an alternative. In both workflows, `acceptCompletedPlan` stores the snapshot in `latestPlan` and sets `awaitingAction` to `true`.

With questionnaires enabled, `agent_settled` can open the review menu when Pi is idle, no messages are pending, and the plan is still current. In free discussion, the user opens `/plan`. A new planning prompt clears the ready snapshot and lets the user revise the same draft.

### From review to implementation

- **Implement here** switches to Normal mode and sends the request in the current conversation. If sending fails, `startImplementation` restores the previous state.
- **Start fresh and implement** uses [`ctx.newSession`](../src/fresh-implementation.ts) to start in Normal mode. The destination receives the approved plan without the planning conversation or tool results. The source session keeps its plan, even if the user cancels the handoff.

## Data ownership

The [persistence layer](../src/state-persistence.ts) appends `plan-mode-state` entries to the current Pi session branch. On session start or tree navigation, [`restorePlanModeState`](../src/state.ts) reads the latest entry on that branch. If an active workflow has no stored snapshot, it can recover one from a later `plan_mode_complete` result on the same branch.

The draft file is mutable and shared by branches of the same workflow in the original session. `/plan show`, [export](../src/plan-export.ts), and implementation use stored plan text, not a new read of that file. `/plan save` leaves Plan mode and keeps the snapshot in `savedPlan`. During implementation, the [reinjection policy](./settings.md#plan-reinjection) controls whether the extension retains a copy in `activeImplementation`.

The model's instruction history is separate from the current workflow state. If an interaction message arrives late, the coordinator restores it at the request where the model first saw it, not at the end of the conversation. See [ADR 0024](https://github.com/narumiruna/pi-extensions/blob/main/docs/adr/0024-pi-plan-mode-interaction-history.md).
