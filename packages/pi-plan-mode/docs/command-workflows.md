# Plan command workflows

[Back to README](../README.md#-commands)

## Start and choose tools

`/plan start` activates Plan mode without sending a model message.
`/plan <prompt>` starts with an initial planning message, or sends an ordinary follow-up when already active.
Only the exact argument `start` selects direct activation; `/plan start a migration` is a planning prompt.
To start a new session in Plan mode before the first prompt, set [`PI_PLAN_MODE`](../README.md#starting-in-plan-mode) when you launch Pi. There is no startup flag.

Before starting, `/plan tools` or **Choose tools, then start…** stages a session-specific tool policy.
**Done — start with this policy** stores the selection and starts a read-only workflow. In the TUI, Done stays below the tool list. Its count includes all names the policy will store, even those hidden by the search or awaiting registration. It excludes inactive automatic defaults but includes inactive names you explicitly retained.
Press ↑ from the first result or ↓ from the last result to reach Done. If the search has no matches, move to Done explicitly before confirming.
If you opened the picker from `/plan`, Esc returns to the launch menu. Reopen the picker to resume your selection. If you used `/plan tools`, Esc closes the picker. Ctrl+C closes the entire menu in either case. Closing, disposal, session replacement, or shutdown discards unconfirmed choices without changing Plan state, active tools, thinking, or stored selection.
Persistent defaults belong in [Settings](./settings.md).

The TUI selector supports fuzzy search and paging; RPC shows the unfiltered list.
The selector distinguishes callable tools, inactive direct tools, hidden tools, blocked policies, and pending registration.
**Inactive in Pi** means Pi must enable the tool separately; **blocked by Plan policy** cannot be enabled by selecting the row.
For inactive built-in `grep`, `find`, and `ls`, follow the [Pi settings setup](./settings.md#enable-inactive-built-in-search-tools-in-pi) before reopening the selector.
Native MCP tools are explicit opt-ins; registered `codemode` and `deferred` exposure is selectable without direct activation.
Select the needed orchestrator separately, and select every nested callee; neither choice grants the other permission.
Selected names awaiting metadata stay selected for first-request resolution.
Reopen the selector to refresh newly registered tools.
Active and ready workflows keep their tool policy. Exit and start a new workflow to change the allowlist.
See [Planning and implementation](../README.md#-planning-and-implementation) for the first-request policy boundary, completion, and same-session versus fresh-session handoff.

## Managed Markdown drafts

Plan mode admits one draft only for a new workflow using the automatic tool policy. At its first model request, the effective Pi tools named `read`, `write`, and `edit` must all be active, identifiable as native, and directly available. Plan mode does not activate tools. Workflows using `/plan tools` or `defaultPlanTools`, workflows already active before the feature, and workflows that cannot safely create the draft directory stay read-only. Changing tool availability later does not admit a draft to an already frozen workflow. If saving draft admission to the session fails, the next request can retry setup for the same workflow. Plan mode removes only the empty workflow directory it created for the failed admission.

Plan mode creates a private directory under `<Pi agent directory>/pi-plan-mode/drafts/<workflow-uuid>/`. The first native `write` creates `plan.md`; no project file is created. Only direct, active native `write` and `edit` calls with that exact absolute path are admitted. Links, path aliases, nested writes, and same-named extension tools are not allowed. This is a tool policy, not a filesystem sandbox: do not use untrusted extensions, shell overrides, or programs that modify the draft directory while Pi is running. The file queue coordinates operations within one Pi process, not concurrent Pi processes.

Successful writes refresh the configured Plan pane from the file, not from tool arguments or diffs. The pane also refreshes on restore, after a cancelled mutation settles, and at completion. It only opens if there is content to show and the [Plan pane visibility rules](settings.md#plan-pane) allow it. It does not watch external edits. Native `read` limits the whole draft to 50 KiB and 2,000 lines; Plan mode also requires at most 50,000 JavaScript characters and non-whitespace content for completion. A missing, blank, unreadable, or oversized draft cannot be completed. Update the file and retry `plan_mode_complete({})` in a separate call after all writes finish.

Revisions reuse the same draft. Reload, resume, and tree navigation restore access only for the original Pi session. Historical branches of that workflow see the same mutable file, not historical file versions. A fork in a different session does not inherit write access, but it can still use a completed snapshot. Leaving or finishing the workflow revokes its draft write permission; Plan mode retains the file for historical restoration and does not clean up drafts automatically. Draft contents supplied to tools may also be retained in the Pi transcript.

## Questionnaires and free discussion

New Plan workflows use the last saved interaction mode by default, even in a new session. With no saved choice, or with [Remember interaction mode](settings.md#remember-interaction-mode) off, new workflows start with questionnaires.

Before each model request, Plan mode checks whether the current client can show a questionnaire. This check does not change your saved preference.

- **Questionnaires with interactive TUI or RPC:** The planner should use `plan_mode_question` for important decisions it cannot resolve by inspection. There is no question count limit. Each question has 2–4 options. RPC displays the questions in sequence, even for a single tool call.
- **Questionnaires without interactive UI:** The planner should ask one concise question in plain text instead of calling the tool to check availability. This includes print and JSON modes. The planner must still use `plan_mode_complete` when the plan is ready. When you resume in an interactive client, questionnaires are available again.
- **Free discussion:** The planner can respond in ordinary text, even in an interactive client.

The planner should group questions in one call only if no answer changes the need, options, or recommendation for another question. For example, if you already chose scheduled exports, it can ask about file format and frequency together. If scheduling is undecided, it should first ask whether to schedule exports and wait for your answer before asking about frequency.

Pi limits each tool reply to 50 KiB and 2,000 lines. Plan mode sends a single line of JSON. If needed, it omits repeated question text and represents choices by their one-based option numbers in question order. It keeps all answers and notes in the tool result details.
If the compact reply still exceeds the limit, Plan mode sends only complete answers that fit and warns you which answers the planner did not receive. Expand the tool result or inspect the RPC result details, then send a short summary of the missing answers to continue. The planner is instructed not to guess those decisions.

In TUI, Ctrl+Shift+S switches the active workflow between questionnaires and free discussion by default. It works while the main editor is idle or that workflow's questionnaire is open.
It does not leave Plan mode or change its tool policy, including whether the model can edit a managed draft.
To change the key, use [Interaction shortcut](settings.md#interaction-shortcut). The separate `toggleShortcut` setting still controls entry to and exit from Plan mode.
The editor widget points to `/plan` and shows the key if Plan mode registered it.

Use **Switch to free discussion** or **Enable questionnaires** in the active `/plan` menu, including when a completed plan is ready.
If a key does not work while a questionnaire is open, cancel the questionnaire first. Cancelling discards unsubmitted answers. Then wait until Pi is idle before opening `/plan`.
A terminal without support for the modified key can send Ctrl+Shift+S as Ctrl+S; that does not switch modes.
If you configure Alt+S and Option+S types `ß` on macOS, the terminal sent a character, not the shortcut. To use the shortcut, configure the terminal to send Meta for Option.

Switching from an open questionnaire closes it, discards every unfinished answer, custom answer, and note, and stops its run's automatic continuation.
The main prompt draft stays unchanged; no questionnaire content is copied into it and no message is sent.
Free discussion permits plain-text follow-up questions and ordinary text responses without opening questionnaires.
The agent cannot enable questionnaires itself.
Enabling them again changes only the interaction mode: it does not call the model, reopen old questions, or open a previously suppressed ready menu.
After the next user message, the agent decides whether new questions are needed from the latest discussion.

A completed plan in discussion is displayed and stored with `plan ready`, while the widget continues to show free discussion.
No automatic action menu takes focus; open `/plan` manually to implement, save, export, revise, or exit.
Further discussion uses the existing plan revision flow.

`/plan finalize` asks the planner to complete the plan or resolve any remaining decisions using the current interaction mode. With questionnaires enabled and interactive UI available, Plan mode retries once if a normal response neither asks through the tool nor completes the plan. It does not retry a plain-text question in free discussion or without interactive UI.

An active workflow restores its own interaction mode after reload, resume, branch navigation, or compaction. Old workflows without this state use questionnaires.
Restoring, leaving, saving, or handing off a workflow does not update the remembered choice. If Plan mode cannot recover the interaction state, run `/reload` before continuing or using `/plan finalize`.

RPC uses the same active `/plan` menu while idle; it does not receive the TUI shortcut.
Other running work and unrelated dialogs do not accept the toggle.
Print and JSON modes do not add interactive UI or an interaction-switch route.

In a TUI questionnaire, moving the cursor does not change an answer. If choosing another option or pressing `n` on it would discard a note, Pi shows both options and the note. Keep the original answer with Enter on the default choice or Esc. To replace it, select **Change answer and delete note**. A replacement custom answer must pass validation before it replaces the original. Editing an existing custom answer preserves its note.

Esc outside the confirmation closes the questionnaire unless a custom editor owns the key. Ctrl+C closes the questionnaire even during confirmation. Closing the questionnaire or cancelling an RPC dialog discards unsubmitted answers without switching modes.
Only a normal close returns `reason: "cancelled"`. An interrupted question or a question from a previous session or workflow expires (`stale`).
If the tool is called without interactive UI, it returns `reason: "ui_unavailable"`. Only `cancelled` and `ui_unavailable` let the planner ask a concise plain-text question instead of reopening the questionnaire.
If the UI fails to initialize or run the questionnaire, the agent receives a tool error (`questionnaire_failed`), not a cancellation.
A blank custom answer or an invalid submission returns `invalid_response`. Neither error records a decision or sends the underlying exception to the model.

## Busy transitions and recovery

Wait for Pi's run to settle before starting, exiting, saving, exporting a ready plan, implementing, or using another state-changing menu action or configured shortcut.
Busy transitions leave state unchanged and report a warning in TUI/RPC or an error in print/JSON mode.
The interaction shortcut inside the current questionnaire is the only exception.
An ordinary follow-up or `/plan finalize` can still run while Plan mode is active because neither changes its mode contract.

`show`, `save`, `export`, and `implement` require an applicable stored plan; `finalize` requires active Plan mode.
Cancellation and failed implementation preflight leave the stored plan intact.
For finalization retries, fresh-session recovery, and non-interactive limitations, see [Planning and implementation](../README.md#-planning-and-implementation).

## Export Markdown

`/plan export [path]` writes a ready, saved, or active implementation plan.
Without a path, it uses the configured **Export destination**, defaulting to `PLAN.md`; an explicit path always overrides the setting for that export.
Relative paths resolve from Pi's current working directory at export time, absolute paths stay absolute, a leading `@` is accepted, and missing parent directories are created.
Existing files, directories, and symbolic links are never overwritten: choose another path or remove the target first.
The output preserves accepted Markdown exactly apart from one trailing newline.

In TUI or RPC, **Export plan…** asks for a destination and shows the configured value and its resolved path.
Submit an empty value to use the configured destination.
A failed export retains the TUI draft for correction or reopens the RPC input; Escape returns without writing.

A successful ready-plan export ends Plan mode, restores thinking, and clears the ready state without starting a model turn or changing active tools.
Saved and active implementation exports preserve their existing state.
Failed or cancelled exports leave Plan state unchanged.
Export is an explicit user-requested file mutation. The exported file is not the managed draft and cannot be changed by native Plan-mode editing calls.
