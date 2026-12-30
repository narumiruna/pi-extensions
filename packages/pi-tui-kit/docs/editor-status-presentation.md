# Editor status presentation

[API reference](./api.md#-editor-status-widgets) · [README](../README.md)

The optional editor status helpers update one extension-owned widget without taking over Pi's layout, input, or terminal.
`EditorStatusWidget` keeps its original unnamed passive frame and supports an optional named, collapsible divider.
The owner supplies immutable display snapshots, safe text, summaries, priority, row budgets, and domain policy.

## Ownership and admission

| Helper | Real consumers | Shared responsibility |
| --- | --- | --- |
| `createEditorStatusPublisher` | Progress, Subagents | Retain a visible component, replace its latest snapshot, request rendering, and clear its exact key. |
| `createEditorStatusView` | Progress, Subagents | Session-local manual modes and explicitly armed one-shot compaction. |
| `createEditorStatusCollection` | Progress, Subagents | Bounded authoritative replacement and independent item presentation. |

Progress retains its saved progress, model-context contract, and completion timer.
Subagents retains its runtime, active-job projection, subscriptions, and elapsed-time refresh.
No helper imports another extension, identifies extension-specific state, or owns a shared registry.

The approved collection scope is whole-snapshot `replace`.
Current Progress and Subagents sources do not provide two compatible incremental display-data boundaries; `upsert`, `push`, and `append` are deliberately absent.
Do not manufacture an incremental API by splitting a complete snapshot into item updates.

## Stable publication

Import `createEditorStatusPublisher` from `@narumitw/pi-tui-kit/editor-status-publisher`.
Pass `key`, `context`, `isCurrent`, and `render(snapshot, theme, width, rows)`.
The render callback returns complete terminal lines, including the standard `EditorStatusWidget` divider as its first line.
Supply `name` to replace that first divider with `─ ▾ Name ───` in TUI mode without adding a row.
Supply `summary(snapshot, width, rows)` for short, current divider text such as `─ ▾ Progress · 1/4 complete ───`.
The callback runs for visible named TUI frames, including collapsed frames; it is not called for RPC or unnamed output.
Keep summary text unstyled. Kit sanitizes it before width-safe rendering and rejects output if a callback replaces the snapshot or owner.
A renderer may return only its standard divider when the summary is the complete visible content. Return `[]` only to hide the widget.
Owners remove duplicate body headers themselves; Kit does not inspect or rewrite domain text.
An unmodified primary-button click anywhere in the widget collapses it to `─ ▸ Name ───`; clicking anywhere on that line restores the latest body.
Only fullscreen Pi routes mouse events. The control never requests editor focus; wheel, drag, modified clicks, other buttons, and OSC 8 link cells do not toggle it.
Press, drag, and release remain native so body text can be selected and copied.
A click requires a prior eligible press at the same local and screen coordinates with the same dimensions.
An unchanged selection redraw keeps that press; invalidation, changed content, disposal, or moved geometry cancels it.
`setCollapsed(false)` restores the body from an owner keyboard action and requests a render after a change.
RPC keeps the original complete string snapshot; headless and RPC publishers reject disclosure changes.

`publish(snapshot)` mounts once when visible.
Later immutable snapshots invalidate that component and request a Pi render rather than calling `setWidget()` again.
The callback receives the current public theme and terminal dimensions; do not retain already-styled lines across theme changes.
`publish(undefined)` hides the widget, and `dispose()` releases its owned mount idempotently.
Headless contexts acquire no UI resources; RPC receives plain string snapshots at 80 columns and 36 rows.
The owner may retain its existing TUI-only scope instead of enabling RPC.

Disclosure state belongs to one publisher and survives ordinary snapshots, hide/show, theme changes, resize, and host remounts.
A fresh publisher starts expanded; owner session/tree resets can also call `setCollapsed(false)`.
The snapshot renderer still runs while collapsed so owner visibility and row-budget decisions remain authoritative.
Disclosure does not stop background work, edit saved settings, clear attention, or change jobs, tasks, permissions, or tool activation.
No global widget registry or terminal-input listener is installed.
For direct `EditorStatusWidget` mounts, pass a stable owner-local `EditorStatusWidgetState` across replacements and forward mouse and disposal methods through every wrapper.
For a direct mount, use a `summary` string or getter to keep the divider current. If the label must adapt to the space available, supply `renderLabel(width)` instead. Use `renderCollapsedBody(width)` to keep actions visible when the details are hidden. See the [direct mount example](./api.md#-editor-status-widgets).

Existing owner controls restore the body without changing domain data:

| Widget | Keyboard restore path |
| --- | --- |
| Progress | `/progress` → Widget view → default, details, or summary. |
| Subagents | `/subagents settings` → Status view → Job rows or Counts only. |
| Files | Open `/files`. |
| Plan mode | Open `/plan` without arguments. |
| Active tools | Open `/tool`. |
| Chat | `/chat` → select an enabled widget display mode. |
| Ticker | `/ticker refresh` or the existing Refresh action. |
| Cache hit monitor | Use the existing toggle to hide, then show the monitor. |
| Sync | Open `/sync`. |

These are restore paths, not new commands. Existing disable, attention, and visibility policies still apply.

This prevents ordinary updates from moving a widget after its siblings.
It does not reserve global positions: Pi inserts a hidden widget at the end when it is shown again.
The publisher cannot find, merge, or protect a widget owned by another extension using the same key.

Create a fresh publisher per owner lifetime, with `isCurrent` checking a session identity and generation or an equivalent owner token.
Dispose it while the owner is still current, before transferring ownership or invalidating its context.
Do not key ownership by `ctx.ui`, because headless sessions can share that object.
Host component disposal invalidates only its mount; an older component cannot clear a replacement.
Failed initialization clears the owned key and reports the original error. If an RPC render or write publishes a newer snapshot before failing, the newer snapshot stays visible.
The owner remains responsible for releasing listeners, timers, pending reads, and domain tasks.

## View state and explicit events

Import `createEditorStatusView` from `@narumitw/pi-tui-kit/editor-status-view`.
Supply `onChange()` to publish the current presentation and `canCompact()` to enforce the owner's disabled/attention policy.

Modes are `default`, `expanded`, `compact`, and `hidden`.
`default` follows the owner's existing display settings.
Explicit `setMode()` cancels the selected automatic trigger, so a later event cannot undo that manual choice.
`setPinned(true)` prevents automatic reduction; it does not override persistent disable settings or physical width/row limits.
Hidden views retain the owner's latest data.
The helper does not cancel jobs or edit saved state.

`setTrigger()` selects `manual`, `user-message`, or `settled-cycle` and arms against the current event position.
The selected automatic rule is consumed once after successful compaction, then becomes `manual`.
Pinning, hidden mode, an ineligible cycle, or a failed `canCompact()` check does not consume it.

Owners connect only the relevant public hooks:

| Owner call | Pi event | Meaning |
| --- | --- | --- |
| `agentStarted()` | `before_agent_start`, automatic `session_before_compact`, or `agent_start` | Begin a processing cycle if one is not already active; preparation and retry starts remain in the same cycle until settlement. |
| `userMessage()` | `message_start` filtered to role `user` | A user-role message has joined processing, including consumed queued or extension-generated messages. |
| `settled(eligible)` | `agent_settled` | Finish the cycle after automatic continuation stops; eligibility is owner policy. |

A settled-cycle rule excludes a cycle already active when it was armed.
Do not equate `!ctx.isIdle()` with an agent cycle: manual context compaction and tree navigation also make Pi busy, without a matching `agent_settled`.
Owners use public preparation/run hooks and automatic compaction reasons (`threshold` or `overflow`) as run evidence; a live `ctx.signal` can identify late attachment to a low-level run.
An earlier extension can hold preparation before an owner's hook runs, so a provisional busy exclusion must be cleared on positive idle or a manual-compaction/navigation hook.
Observe an idle `input` only to clear abandoned tracking, not to count accepted input.
An unfinished preparation closes as ineligible before the next preparation; its earlier automatic compaction remains in the same cycle.
Pi exposes no exact session-run query to extensions, so owners must not infer completion from a missing signal or a maintenance-success hook.

When only general busy state suggests an active cycle, call `view.agentStarted()` provisionally and pass the command's idle waiter to `view.setTrigger("settled-cycle", () => ctx.waitForIdle())`. Omit the waiter for confirmed runs. Do not await it in the command.
Kit registers the promise reaction before a microtask checkpoint. A promise already fulfilled at registration, such as the unbound SDK command's no-op, runs its reaction before the checkpoint and does not count.
Kit separates the provisional cycle from the next start only if the idle callback runs after the checkpoint and before the next `agentStarted()`. Pi can already be busy again when the callback runs.
The first start discards the observation, so a late callback cannot split a retry. A new rule, manual view choice, content revision, settlement, reset, or disposal also invalidates it.

Use a host that binds the command waiter to the session's idle transition, as Pi's TUI and RPC modes do. A missing, failed, or late notification leaves the conservative exclusion in place and can delay the switch by one reply. An SDK adapter must not simulate idle with a delayed no-op.

An eligible future cycle must itself consume a user message after arming; user activity in an earlier excluded or failed cycle cannot expire the rule during a later autonomous cycle.
Queued inputs can share one cycle.
`agent_settled.aborted === false` is not evidence of success; inspect relevant owner outcomes if success is required.

`input` is not accepted-message evidence: it can be handled, rejected, transformed, or queued, and slash commands can bypass it.
Assistant message completion precedes tools, and `agent_end` can precede retries or further work.
The helper makes no physical-human-only, N-turn, first-text, or universal auto-hide claim.

Call `revision(value)` only when meaningful content changes.
It rearms the selected rule against the new event position; repaint, resize, theme changes, elapsed-time ticks, and identical snapshots must not supply new revisions.
`reset()` clears session-local choices and tracking; `dispose()` rejects later actions.
Progress and Subagents rebuild the view on tree navigation. Pi can start work on the new branch before all `session_tree` handlers finish. Keep forwarding run events to the current view until the replacement is ready, including while settings writes finish.

1. At `session_before_tree`, close the previous cycle as ineligible and call `beginNavigation()`. A reply that already compacted the old branch must not compact the new one.
2. Immediately before disposing the old view, call `navigationReply()`. Keep the owner's cycle phase and assistant outcome. Do not reselect the rule against a run that started after the original selection.
3. After setting the new view's content revision, pass the saved result, if any, to `restoreReply()` in the same session. A matching revision preserves the reply rule, its position in the active cycle, or a switch that already occurred during navigation. A changed revision discards it. Fresh views do not inherit idle callbacks, pins, item choices, manual modes, or the next-message rule.

With nested navigation, each handler can restore the same completed switch as it finishes. The next `beginNavigation()` clears the marker so a later navigation does not restore that switch.

## Bounded item presentation

Import `createEditorStatusCollection` from `@narumitw/pi-tui-kit/editor-status-collection`.
Supply finite safe nonnegative `maxItems`, per-item `maxContentSize`, and `measure(value)` in documented owner-selected units.
`replace([{ id, value, revision }])` validates the entire input before replacing it.
Duplicate/empty IDs, oversized content, unsafe measurements, or capacity failures throw without partially changing the previous collection.
The aggregate measured sum must also remain a safe integer.
Values remain caller-owned immutable snapshots; this is not an arbitrary-data deep-clone service.

`snapshot()` returns visible entries in caller order with their `expanded` or `compact` mode.
`item(id)` returns a handle with `compact()`, `expand()`, and `remove()`.
These operations affect display only; the owner publishes after an actual change.
An owner can reconstruct the collection for an explicit reset of all item views.

Use raw stable identities, not sanitized labels or wrapped rows.
Progress identifies duplicate step text by raw text and occurrence without adding an ID to the model schema; Subagents uses job IDs.
Routine replacements preserve item modes and removed-item markers while that ID remains in authoritative input.
After absence followed by reuse, an ID has a new incarnation; old handles cannot change it.
A meaningful revision also invalidates previously obtained handles, while cosmetic refreshes with the same revision keep them valid.
A removed item stays hidden across refresh and does not silently reappear until absence/reuse or an explicit owner reset.
All markers are bounded by the current authoritative input, not accumulated as history.

The owner supplies a truthful summary and item priority.
Count the separator in a supplied total row budget, include omitted/hidden counts, and do not infer available space across other widgets.
When no visible entries remain, clear the widget rather than leaving only a separator.
Manual item removal never deletes a task or hides it from the owner's domain manager.

## Named widget content

Keep the name and a short summary in the divider. Put state that needs more space, safety messages, item rows, and actions in the body.
Order critical state before optional counts so it survives ordinary label clipping when space permits.
Owners retain their standalone RPC, notification, and tool-result labels because those surfaces do not have the named divider.

| Widget | Divider summary | Body |
| --- | --- | --- |
| Progress | Blocked count, completion count, and compact-view active count; removed count when applicable. | Step rows; completion and summary-only views need no duplicate header. |
| Subagents | Current running/queued counts and actual omitted or removed counts. | Job rows; deliberate summary mode does not claim every job was omitted by a limit. |
| Files | Existing name-only divider. | Edit restriction or blocked warning first, followed by queued prompt context. |
| Plan mode | Phase, editing limit, and interaction mode, or saved or implementation state. | Planning and Ready keep one action row when collapsed. Expand for questionnaire details and, while planning, allowed tools. |
| Active tools | Callable-tool count. | Tool groups and exposure markers. |
| Chat | Room, connection attention, and unread state. | Presence counts, mode-appropriate previews, and the dock input target. |
| Ticker | Updating or last-update state. | Quote rows with stale/unavailable markers. |
| Cache hit monitor | Waiting/aggregate state, or LIVE and request number. | Provider/model and metrics; the full formula remains in documentation. |
| Sync | Review state. | Setup identity, selection differences or review reason, and an explicit no-transfer notice. |

Physical-terminal appearance and IME acceptance still require the operator check below.

## Verification and handoff

Deterministic tests cover native regular/fullscreen publication, sibling order, mount/dispose counts, immutable snapshots, themes, narrow widths, RPC/headless behavior, stale owners, and failed initialization.
Pure view/collection tests cover event positions, retries, pin/manual precedence, bounded replacement, atomic failure, removed markers, and stale item handles.
Consumer tests cover existing menus, settings, authoritative state, completion retention, and selected event policies.
Strict external-consumer and eager-graph tests keep display entrypoints limited to Kit display helpers and Pi TUI; view and collection helpers have no runtime dependencies.
Changesets fixtures verify that the Kit minor release raises each adopting consumer's generated dependency floor; exact-artifact publication guards remain required.

Verification uses the repository's pinned Node release and both gates: `npm run check` and separate `npm test`.
Named-disclosure regressions include full-width/body clicks, native drag selection and exact copy, independent owners, current-data restore, keyboard recovery, stale/disposed input, reentrant body/theme callbacks, and moved or replaced press targets in Pi's installed fullscreen host.
The native session tests in `test/editor-status-cycle-runtime.test.ts` cover immediate custom runs after manual compaction and navigation, the reverse order with held preparation, and unsuccessful replies. View tests cover unavailable, late, and stale waiters.
The complete intended diff was reviewed for correctness, security, lifecycle safety, compatibility, regressions, and scope against the extension, settings, README, Kit admission, and coordinated-release guides.
Failure-injection tests cover cleanup exceptions across the consumers, joining source/menu/settings/runtime work, stale context getters, retrying failed publication cleanup, reentrant policy/measurement callbacks, and capacity bypass attempts.

| Text/render contract | Previous behavior | Verified result |
| --- | --- | --- |
| Update widget A while B remains visible | Delete/dispose/reinsert could order B before A. | Retained native regular/fullscreen component keeps A before B and preserves editor input. |
| Progress completion | Completion publication replaced its component. | The existing component changes to the two-row completion summary, then its owned dwell hides it. |
| Compact active jobs | Only detailed job rows were available. | Consumer summary retains active/running/queued and omitted counts within its row budget. |
| Removed item receives cosmetic updates | No independent presentation state. | The raw identity stays hidden until owner reset or absence/reuse; domain data remains available. |
| Cleanup throws during replacement/shutdown | Later invalidation or task release could be skipped. | Cleanup attempts complete, old generations become invalid, tasks are joined, and failures remain observable. |

Use `npm run package:pack -- <unscoped-name>` for dry-run package checks of Kit, Progress, and Subagents.
`node test/editor-status-artifact-smoke.mjs` additionally packs the actual built artifacts, inspects files/exports/licenses, installs them offline outside the workspace with scripts disabled, and verifies isolated ESM/Jiti loading, lifecycle, lazy RPC menus, and provider-free widget behavior.
Its bounded child operation deadline starts after an IPC readiness handshake; package identities, SHA256 hashes, and packed file lists are retained in the temporary evidence directory printed by the script.
This does not publish packages or establish registry availability.

An interactive `pi -e` smoke is not run by the non-interactive coding harness.
Native mock-terminal tests and isolated installed-package Jiti/RPC smokes cover the executable paths without opening an interactive terminal or calling a live provider.
These are automated contracts, not physical-terminal acceptance.
The terminal operator must inspect regular/fullscreen behavior, concurrent widgets, short/narrow resize, themes, manual controls, queued work, typing/paste, and IME placement after passing builds and tests.
Expected results are stable positions during updates, truthful summaries, predictable compaction, and unchanged editor ownership.
Actual terminal appearance, physical input protocols, and IME placement remain unverified until that check; do not release a known correctness or safety defect.

Package publication, tags, registry availability, and release dispatch require separate maintainer authorization.
Publish and verify the exact Kit artifact before dependent publication; a local workspace, pack, or mock registry does not prove registry availability.
