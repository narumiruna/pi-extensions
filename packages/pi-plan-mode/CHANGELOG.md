# @narumitw/pi-plan-mode

## 0.70.0

### Minor Changes

- [#2454](https://github.com/narumiruna/pi-extensions/pull/2454) [`5f4ba68`](https://github.com/narumiruna/pi-extensions/commit/5f4ba685cdeef66d728735f4d2415fbadfd5bc97) Thanks [@narumiruna](https://github.com/narumiruna)! - Expand the Plan mode read-only bash allowlist with reviewed system diagnostic commands.

### Patch Changes

- [#2457](https://github.com/narumiruna/pi-extensions/pull/2457) [`dd7270d`](https://github.com/narumiruna/pi-extensions/commit/dd7270d1c64f407d5744d734f938c0a61589ccb6) Thanks [@narumiruna](https://github.com/narumiruna)! - Ask in plain text without probing for a questionnaire or retrying finalization when interactive UI is unavailable. Group independent decisions in one questionnaire without a question count limit. Each question still has 2–4 options.
- Updated dependencies [[`868a2bd`](https://github.com/narumiruna/pi-extensions/commit/868a2bd06b1b8e47c4621f19864c7c507d46fa82)]:
  - @narumitw/pi-tui-kit@0.81.1

## 0.69.0

### Minor Changes

- [#2450](https://github.com/narumiruna/pi-extensions/pull/2450) [`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c) Thanks [@narumiruna](https://github.com/narumiruna)! - Plan mode keeps Done visible while you choose tools, shows editing limits and actions in two lines, and asks before changing an answer would discard a note. The split pane now defaults to 45% of the available width and keeps your reading position when the draft changes. The automatic handoff menu shows the result of each choice.
  
  Pi TUI Kit API version 25 adds opt-in support for a pinned multi-select action, compact editor status content, and questionnaire note protection. Existing consumers keep their current behavior.

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.68.1

### Patch Changes

- [#2435](https://github.com/narumiruna/pi-extensions/pull/2435) [`ec51c69`](https://github.com/narumiruna/pi-extensions/commit/ec51c6988ae366733629251cbbe63a78b4c0a219) Thanks [@narumiruna](https://github.com/narumiruna)! - Report Plan questionnaire failures and invalid responses as tool errors instead of user cancellations. Distinguish expired questions from questionnaires closed without answers.

## 0.68.0

### Minor Changes

- [#2349](https://github.com/narumiruna/pi-extensions/pull/2349) [`1fb809a`](https://github.com/narumiruna/pi-extensions/commit/1fb809a0b260d57df0ef7143112f304aafb2197d) Thanks [@narumiruna](https://github.com/narumiruna)! - Compact the Plan widget above the editor. Show a scrollbar and the visible row range in split and floating Plan panes only when the plan does not fit.

## 0.67.1

### Patch Changes

- [#2346](https://github.com/narumiruna/pi-extensions/pull/2346) [`4b6d41a`](https://github.com/narumiruna/pi-extensions/commit/4b6d41a843f584deac1556be0fedc0712111a04e) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove dedicated Help actions from slash command menus and submenus. Existing direct `help` subcommands and Status actions remain available.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.67.0

### Minor Changes

- Start a new session in Plan mode when the host exports `PI_PLAN_MODE=1`, so the first turn already runs under the read-only Plan contract. ([#2299](https://github.com/narumiruna/pi-extensions/pull/2299) by [@narumiruna](https://github.com/narumiruna))

## 0.66.3

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.66.2

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.66.1

### Patch Changes

- 08f5831: Add optional focus styles and keyboard adjustment matching to the Kit floating frame entry. BTW and floating document reviews share the same focus styling. BTW and Plan Mode share move and resize directions while keeping their existing shortcuts and position rules.
- 328daff: Share focus switching between floating BTW and document reviews through `@narumitw/pi-tui-kit/floating-focus`. Check mounted components by identity across nested containers and Pi runtime copies, including when Plan Mode returns focus after adjustment. Each window keeps its own shortcuts and sizing behavior.
- 2e8e72e: Add `createPasteGuard()` at `@narumitw/pi-tui-kit/input-guard`. Floating document reviews, BTW, and Plan Mode now ignore shortcut sequences inside bracketed paste even when the markers arrive in fragments. The next key after a paste works normally.
- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.66.0

### Minor Changes

- 619d811: Remember the last questionnaire or free discussion choice across Pi sessions by default. New Plan workflows start with questionnaires if no choice is saved. Turn off **Remember interaction mode** in `/plan settings` to always start with questionnaires. The saved choice does not override the mode of an existing workflow.

## 0.65.0

### Minor Changes

- 50bb256: Use a built-in Markdown template for new plans. It covers the goal, changes, and verification, with optional sections for non-goals, rollback or recovery, and assumptions. You can still ask for a different format in your planning prompt.
- cd4e332: Use Ctrl+Shift+S by default to switch between Plan mode questionnaires and free discussion. Change the key under `/plan settings` → **Interaction shortcut**, or switch from the active `/plan` menu when the key is unavailable. Add the focused Pi TUI Kit `key-overlap` entry point for native shortcut conflict checks.

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.64.0

### Minor Changes

- 5b966d7: Replace F2 with Alt+S to switch between questionnaires and free discussion in the terminal UI. The `/plan` menu still works when Alt+S is unavailable. F4 still controls the Plan pane.

## 0.63.4

### Patch Changes

- ef2bb4a: Restore missing mode instructions and approved plans after retained history without moving them on later requests. Preserve Pi system and tool updates in place on hosts that support full-transcript hooks.

## 0.63.3

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.63.2

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.63.1

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.63.0

### Minor Changes

- 1d22c5f: Share a movable, resizable floating frame between BTW and Plan Mode. Plan Mode adds an optional live, read-only Floating Plan pane that leaves focus in the main editor until explicitly activated. BTW keeps its existing floating behavior.

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.62.1

### Patch Changes

- ef62d91: Start the fullscreen Plan pane at half the available width and remember its last dragged width across sessions and restarts.

## 0.62.0

### Minor Changes

- cb6b507: Open the fullscreen Plan pane only when a draft or completed plan has content to show. Press F4 from the main editor to hide or reopen it on the configured side without changing settings.

## 0.61.0

### Minor Changes

- bfd6893: Show the current completed plan in a read-only side pane in Pi's fullscreen terminal. Place the pane on the left or right, or turn it off from Plan settings.
- 7f3b7b1: Use Pi's native file tools to maintain one managed Markdown draft in eligible Plan workflows. The fullscreen pane previews successful changes, and `plan_mode_complete({})` snapshots the draft for review and implementation. Read-only workflows retain text-based completion.
- d5d3ad2: Drag the fullscreen Plan pane divider to resize it on either side. The pane and conversation keep usable widths, and the chosen width stays in effect only while the pane is mounted.
- 4bdddb6: Show a short completion confirmation in the conversation while the fullscreen Plan pane displays the same plan. Keep the full result when the pane is hidden and preserve it in exports and non-interactive output.

### Patch Changes

- 2dc2026: Allow `git --no-optional-locks status --short` and other reviewed Git inspections with this flag in Plan mode's Bash and PowerShell tools. Subcommands and other arguments still pass their existing safety checks.
- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.60.3

### Patch Changes

- df62c83: Fix duplicate option numbers in Plan mode questionnaires in TUI and RPC.
  Recognize complete sequences that use `1.` or `1)`, even with leading spaces.
  Keep the prefixes if removing them would leave a label with no visible text.
  Show predefined option numbers apart from the answer text on the TUI review
  page. Leave selected answers unchanged.
- Updated dependencies [df62c83]
  - @narumitw/pi-tui-kit@0.70.1

## 0.60.2

### Patch Changes

- 757800f: Skip unchanged branch-local state writes so an idle instance does not append a stale state branch during shutdown. Preserve meaningful state changes and completion recovery, and make repeated shutdown share one cleanup task.

## 0.60.1

### Patch Changes

- cf7b63d: Put editor widget names and short current count/state summaries in their divider lines. Remove duplicate body titles while retaining safety text, detail rows, privacy modes, and standalone RPC/tool output. In fullscreen Pi, click anywhere in a widget to collapse it to one named line, then click that line to restore the latest content. Preserve independent, session-local disclosure through updates without taking editor focus, changing domain data, or stopping background work. Existing owner controls provide keyboard restoration; regular-mode mouse input remains terminal-owned.
  
  The Kit minor release supplies the named widget state and publisher disclosure APIs. Changesets raises all adopting consumers' Kit dependency floors in the same Version PR. Publish and verify the exact Kit artifact before its consumers.
- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.60.0

### Minor Changes

- 522796b: Add free discussion within Plan mode. Switch with F2 when no native Pi binding uses it, or use the active `/plan` menu. Switching discards unfinished questionnaire answers without changing the main prompt draft. Discussion keeps read-only restrictions and stores completed plans without opening an automatic action menu. Restore the interaction mode with the workflow; new workflows start with questionnaires enabled.

### Patch Changes

- 227aedc: Preserve wide graphemes in expanded question details and prevent leading combining marks from making decorative prefixes exceed the viewport. Apply the same bounds to questions, answers, notes, cancellations, and errors.
- b6da988: Show compact, themed question-and-answer summaries in the transcript, with full questions and notes available when tool output is expanded.
- Updated dependencies [4f79c28]
  - @narumitw/pi-tui-kit@0.69.1

## 0.59.6

### Patch Changes

- 6c76ef1: Report inline Plan questions, Notes template editing, and Progress settings as waiting for user input on supported Pi hosts and terminals. Add optional consumer-owned blocked metadata to Kit custom interactions and questionnaires without marking loaders or changing RPC and print behavior. Settle host-disposed interactions and drain their work without interrupting native reset or restoring stale editor drafts.
- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 0.59.5

### Patch Changes

- 9d3e0d7: Prevent passive UI timers from keeping Node alive while preserving status expiry, settings reloads, paste handling, and cleanup.
- Updated dependencies [9d3e0d7]
  - @narumitw/pi-tui-kit@0.68.1

## 0.59.4

### Patch Changes

- 9f80b89: Reuse published Kit interaction ownership for native Progress and Subagents settings while preserving ordered saves, rollback, and durable-save recovery after the screen closes.
  
  Share passive widget framing in Subagents, Tool, Plan Mode, and Cache Hit Monitor. Keep domain rendering and lifecycle ownership local, bound narrow and invalid widths, and retain lazy loading of Kit menus and other interactive APIs.
- Updated dependencies [077137a]
- Updated dependencies [9f80b89]
- Updated dependencies [efc474c]
  - @narumitw/pi-tui-kit@0.66.0

## 0.59.3

### Patch Changes

- fed7bfb: Handle Pi custom-message run starts without consuming queued file quotes, clearing ready plans, or applying user-prompt Goal ownership logic.

## 0.59.2

### Patch Changes

- 2708319: Require Pi TUI Kit's published questionnaire custom-editor fix so existing lockfiles cannot retain a Kit release that bypasses the configured editor factory or mishandles editor submissions and key-release cycles.

## 0.59.1

### Patch Changes

- 000bd50: Use Pi's publicly configured custom editor factory for TUI questionnaire answers and notes. Custom editors own editing and submission keys, while Ctrl+C remains hard cancellation and the main prompt editor stays untouched. Preserve raw expanded drafts, fragmented paste safety, default-editor and non-TUI behavior, and release questionnaire-owned editor instances when the interaction ends.
  
  Honor custom editor submission values without replacing intentional normalization with the original draft, and retain editor-owned key-release cycles across answer and note transitions.
- Updated dependencies [000bd50]
  - @narumitw/pi-tui-kit@0.65.2

## 0.59.0

### Minor Changes

- 51d8c21: Restrict `safeSubcommands` trust to individual parsed Bash and PowerShell segments. A matching prefix no longer exempts trailing commands or bypasses the shell parser: every segment must pass its own policy, and unsupported syntax such as redirects and multiline input remains blocked.
  
  This is a compatibility change from full-command trust. Simple configured commands and trusted arguments remain supported, but chains require each additional segment to be independently permitted. Run workflows requiring parser-unsupported syntax outside Plan mode after review. The settings schema is unchanged, and explicitly trusted commands and their arguments can still mutate data or execute code; this setting is not a read-only guarantee or sandbox.

## 0.58.4

### Patch Changes

- 9621cda: Distinguish inactive Pi tools from Plan-policy blocks in Settings and the pre-start picker, and explain how to enable built-in search tools through Pi settings without changing tool activation or execution policy.
- dbc6e8e: Allow explicit selection of native MCP and orchestration tools in Plan Mode. Honor registered callable exposure without direct activation while preserving automatic core defaults, frozen workflow policies, and per-call nested safety checks.
- acb3aaf: Allow case-insensitive inspection flags such as `rg -i` and `grep -i` in the Plan mode shell policy.

## 0.58.3

### Patch Changes

- 26e8801: Make Plan-mode shortcut changes explicitly take effect after `/reload` or restarting Pi. Keep startup shortcut registrations stable, remove ineffective live rebinding, and show the configured and startup-loaded values with reload guidance in Settings. Other settings retain their existing reload behavior.
- Updated dependencies [e6db042]
  - @narumitw/pi-tui-kit@0.65.1

## 0.58.2

### Patch Changes

- 8abd5b7: Keep generated extension runtime graphs inside Pi's Jiti-loaded TypeScript path to avoid duplicate peer-runtime evaluation during startup. Add measured generated runtimes for Context Management, Herdr, and TypeSafe Search.

## 0.58.1

### Patch Changes

- 67a3049: Adapt provider, transcript, usage, deferred-tool, and telemetry behavior to Pi's current runtime contracts, including accurate cache-warming accounting and exclusion from ordinary generation traces.

## 0.58.0

### Minor Changes

- b745330: Add persistent fresh implementation model and thinking defaults with a same-as-plan fallback.
- 0ef037d: Add one-shot model and thinking selection before fresh ready-plan implementation.

### Patch Changes

- 7c9a062: Defer automatic ready-plan fresh session handoffs until lifecycle dispatch and prompt cleanup finish.
- Updated dependencies [4485b49]
- Updated dependencies [6b1e009]
  - @narumitw/pi-tui-kit@0.62.0

## 0.57.1

### Patch Changes

- 31b3dde: Remove the implementation model and thinking selectors, restoring Plan implementation handoffs to the current model and normal thinking behavior.

## 0.57.0

### Minor Changes

- e2af16b: Add optional implementation model and thinking defaults plus per-menu implementation options for same-session and fresh-session handoffs. Apply choices only at implementation start without changing Pi defaults or automatically restoring the planner's model after a run ends.

### Patch Changes

- Updated dependencies [317f7bd]
  - @narumitw/pi-tui-kit@0.61.0

## 0.56.0

### Minor Changes

- e230348: Allow narrowly validated local `hostname`, `tasklist`, `Get-Process`, and `Get-Service` inspections in Plan mode by default.
- 708cc2e: Let users add arbitrary `safeSubcommands` entries and treat every configured command-subcommand prefix as fully trusted for Plan-mode Bash and PowerShell calls.

## 0.55.3

### Patch Changes

- 14068d2: Allow reviewed Git inspections to use current-working-directory `git -C <path>` forms, and report actionable reasons when Plan mode denies an unavailable, inactive, frozen, blocked, or unselected tool.

## 0.55.2

### Patch Changes

- Updated dependencies [40182e5]
  - @narumitw/pi-tui-kit@0.59.0

## 0.55.1

### Patch Changes

- b99b3db: Resolve explicitly selected tools registered before the first Plan request without mutating Pi's active tool schemas.

## 0.55.0

### Minor Changes

- b59cdbc: Remove the `toolVisibility` setting and keep Plan helper schemas stable from startup.
  Retired settings keys are ignored and preserved, while globally visible helper metadata now distinguishes `/plan` from ordinary planning workflows.

## 0.54.0

### Minor Changes

- ab467e0: Allow Pi's active native PowerShell tool to run reviewed read-only file, directory, Git, and GitHub inspections in Plan mode while blocking mutation and unsupported dynamic syntax.

## 0.53.1

### Patch Changes

- 02878f5: Add an editor-style divider above the Plan mode widget.
- 3346683: Publish generated lazy chunks at the JavaScript paths referenced by each extension runtime so deferred menus and implementations load correctly through Pi's Jiti loader.
- Updated dependencies [b9eba3a]
  - @narumitw/pi-tui-kit@0.58.0

## 0.53.0

### Minor Changes

- c194597: Make conversation-history-only implementation the default, use Codex-style kickoff prompts without active-plan injection, and clarify Plan reinjection controls.
- e74ee84: Add configurable Plan helper visibility and default to revealing the helper tools on the first successful Plan activation.
- 67eb77b: Remove the `--plan` startup flag. Start Plan mode after launch with `/plan start` or begin with a prompt through `/plan <prompt>`.
- da265a0: Keep Plan and Normal requests on one append-only conversation with stable tool schemas, versioned mode contracts, and a runtime Plan tool allowlist that no longer activates inactive tools.

### Patch Changes

- df584db: Keep unused resumed sessions free of mode contracts and reject `/tree` navigation to internal transition markers.
- 5be9aa2: Prevent active agent runs from mixing Plan and Normal tool contracts, and retry explicit structured finalization once after settlement when the model responds with prose only.

## 0.52.0

### Minor Changes

- 85d13c8: Coordinate Plan-mode activation through Workflow Mutex Protocol v1 so cooperating agent workflows cannot start in the same Pi session.

## 0.51.1

### Patch Changes

- 8540d0f: Simplify single-question TUI questionnaires with a plain header and immediate answer submission while retaining tabbed Review for multiple questions.
- 5785cb4: Reuse Pi TUI Kit's questionnaire runner while preserving Plan mode answer and lifecycle behavior.
- Updated dependencies [8540d0f]
  - @narumitw/pi-tui-kit@0.57.1

## 0.51.0

### Minor Changes

- 416da47: Add tabbed TUI Plan questions with answer notes and final review.

## 0.50.1

### Patch Changes

- 30bc076: Load each extension from a generated TypeScript runtime to reduce Jiti package startup work while preserving existing first-use boundaries.

## 0.50.0

### Minor Changes

- 160f2fc: Add an optional `toggleShortcut` setting and a **Plan mode shortcut** Settings row so the global Plan-mode keybinding can be chosen, and keep it disabled while the setting is omitted. Reload the settings file automatically when it changes and rebind the configured shortcut immediately after a Settings save.
