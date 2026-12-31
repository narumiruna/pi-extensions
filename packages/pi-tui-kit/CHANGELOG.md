# @narumitw/pi-tui-kit

## 0.81.1

### Patch Changes

- [#2459](https://github.com/narumiruna/pi-extensions/pull/2459) [`868a2bd`](https://github.com/narumiruna/pi-extensions/commit/868a2bd06b1b8e47c4621f19864c7c507d46fa82) Thanks [@narumiruna](https://github.com/narumiruna)! - Update Pi Inspect to `@radix-ui/react-collapsible` 1.2.8. Raise the minimum versions of `re2js` to 2.13.1 in Pi Starship, `fast-xml-parser` to 5.12.2 and `minimatch` to 11.0.28 in Pi Sync, and `diff` to 10.0.1 in Pi TUI Kit.

## 0.81.0

### Minor Changes

- [#2450](https://github.com/narumiruna/pi-extensions/pull/2450) [`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c) Thanks [@narumiruna](https://github.com/narumiruna)! - Plan mode keeps Done visible while you choose tools, shows editing limits and actions in two lines, and asks before changing an answer would discard a note. The split pane now defaults to 45% of the available width and keeps your reading position when the draft changes. The automatic handoff menu shows the result of each choice.
  
  Pi TUI Kit API version 25 adds opt-in support for a pinned multi-select action, compact editor status content, and questionnaire note protection. Existing consumers keep their current behavior.

## 0.80.2

### Patch Changes

- [#2407](https://github.com/narumiruna/pi-extensions/pull/2407) [`7f13cb3`](https://github.com/narumiruna/pi-extensions/commit/7f13cb3d5ff25385f3aca95da667850811e43297) Thanks [@narumiruna](https://github.com/narumiruna)! - Prevent a press on search or a passive row from activating a menu item after a resize. Pi Notes now routes clicks to visible notes and search fields in short terminals. Pi Sync uses the standard settings layout from six terminal rows up and keeps search accessible when no settings match.

## 0.80.1

### Patch Changes

- [#2384](https://github.com/narumiruna/pi-extensions/pull/2384) [`f830362`](https://github.com/narumiruna/pi-extensions/commit/f830362deb079215b7b76ec9835ff57c738f9119) Thanks [@narumiruna](https://github.com/narumiruna)! - Fix macOS issues with case-only settings renames during Pull and rollback, operation lock cleanup after a clock change, and cancellation of external editors launched through a wrapper.

- [#2383](https://github.com/narumiruna/pi-extensions/pull/2383) [`cabdf09`](https://github.com/narumiruna/pi-extensions/commit/cabdf098c0ed3ac21f61016a2e56575bc8dbf295) Thanks [@narumiruna](https://github.com/narumiruna)! - Share terminal sequence handling between the single-line and document sanitizers in TUI Kit. Reuse the same object check across matching Usage providers without changing how they interpret responses.

## 0.80.0

### Minor Changes

- [#2345](https://github.com/narumiruna/pi-extensions/pull/2345) [`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f) Thanks [@narumiruna](https://github.com/narumiruna)! - Add Pi TUI Kit's `runEditor()` multiline dialog. On cancellation, the dialog checks child process identities during Unix cleanup and restores input only to a live terminal, even when shutdown events overlap. Use an editor command that waits until you finish editing. On Windows, use an `.exe` instead of a batch wrapper. Voice and Imagegen prompts and Fleet tasks and messages now support external editing without submitting. Fleet warns about partial launches and keeps a completed launch when cancellation arrives during cleanup. Goal, Starship, and Statusline use the same Pi-style dialog to prevent narrow-window crashes and preserve long pastes across external edits. Goal can recover from a failed prompt after the menu closes without overwriting a newer Goal.

## 0.79.1

### Patch Changes

- Update the runtime dependencies for Pi AgentFS (`just-bash` 3.6.4), Pi Inspect (`@radix-ui/react-collapsible` 1.2.4), Pi Starship (`re2js` ^2.11.0), Pi Subagents (`ignore` ^7.0.18), Pi Sync (`minimatch` ^11.0.13), and Pi TUI Kit (`highlight.js` 11.13.0). ([#2318](https://github.com/narumiruna/pi-extensions/pull/2318) by [@narumiruna](https://github.com/narumiruna))

## 0.79.0

### Minor Changes

- Show a vertical scrollbar when a floating review overflows its window. In fullscreen mode, click the track or drag the thumb to scroll. Keyboard scrolling stays the same in both TUI modes. ([#2292](https://github.com/narumiruna/pi-extensions/pull/2292) by [@mvanhorn](https://github.com/mvanhorn))

### Patch Changes

- Preserve queued menu edits and navigation, reject obsolete setting values, settle tasks after host disposal, and keep newer RPC status updates visible after a failed write. Fix masked xterm and combining-character input, questionnaire undo, paste handling across focus changes, scrollbar dragging, and compact review paging. ([#2296](https://github.com/narumiruna/pi-extensions/pull/2296) by [@narumiruna](https://github.com/narumiruna))

## 0.78.0

### Minor Changes

- ac1b1ba: Let editor status views observe the command's idle transition when a run is unconfirmed. Progress and Subagents now count the first successful reply to a queued user message after manual compaction or tree navigation, while excluding runs already in preparation. When widget content is unchanged, replies on the new branch count even if they start or finish before navigation handlers return.

## 0.77.0

### Minor Changes

- 08f5831: Add optional focus styles and keyboard adjustment matching to the Kit floating frame entry. BTW and floating document reviews share the same focus styling. BTW and Plan Mode share move and resize directions while keeping their existing shortcuts and position rules.
- d8cb72e: Read a project text file in a searchable, read-only floating window with `/files open <path>` or by clicking a local Markdown link in a fullscreen message. Viewing a file does not queue context or change edit permissions. Dragging from inside a file window keeps selection and copying inside its borders.
  
  Floating document reviews leave space for the standard editor and footer when possible. In fullscreen mode, click a floating document review or the editor to switch focus. You can type and send prompts without closing the file viewer. Use the title bar to minimize, maximize, restore, or close the review. An accent-colored border and bold title show when the review has focus, as in Pi BTW. The optional `focusShortcut` is unbound by default. Set or clear it for file viewers under `/files` → Settings → Viewer focus shortcut.
- 328daff: Share focus switching between floating BTW and document reviews through `@narumitw/pi-tui-kit/floating-focus`. Check mounted components by identity across nested containers and Pi runtime copies, including when Plan Mode returns focus after adjustment. Each window keeps its own shortcuts and sizing behavior.
- 2e8e72e: Add `createPasteGuard()` at `@narumitw/pi-tui-kit/input-guard`. Floating document reviews, BTW, and Plan Mode now ignore shortcut sequences inside bracketed paste even when the markers arrive in fragments. The next key after a paste works normally.

## 0.76.0

### Minor Changes

- cd4e332: Use Ctrl+Shift+S by default to switch between Plan mode questionnaires and free discussion. Change the key under `/plan settings` → **Interaction shortcut**, or switch from the active `/plan` menu when the key is unavailable. Add the focused Pi TUI Kit `key-overlap` entry point for native shortcut conflict checks.

## 0.75.1

### Patch Changes

- 1021ef6: Give floating windows a quieter outline with space around the title and a continuous bottom border. Floating document reviews use the theme's muted border color. Window controls and sizing stay the same.

## 0.75.0

### Minor Changes

- bb17df4: Add optional minimize, maximize, and close controls to Kit floating frames. Use them in BTW to resize or dismiss the floating side thread without losing its draft when switching window sizes.

## 0.74.0

### Minor Changes

- 802416f: Show changed files in a searchable Pi Sync TUI list and load a read-only diff for the selected file. Use Kit's optional floating document review where it fits and the inline review on smaller terminals. The daemon bounds and isolates previews by client and keeps the existing RPC summary operation unchanged.

## 0.73.0

### Minor Changes

- 3cbbbc5: Resize `FloatingFrame` from all four edges and corners in Pi fullscreen mode. Drag the title text to move the window and the top border to resize it. The existing bottom-right grip and keyboard resize API remain supported.

## 0.72.0

### Minor Changes

- 1d22c5f: Share a movable, resizable floating frame between BTW and Plan Mode. Plan Mode adds an optional live, read-only Floating Plan pane that leaves focus in the main editor until explicitly activated. BTW keeps its existing floating behavior.

## 0.71.0

### Minor Changes

- 1cbb470: Add a lightweight `key-syntax` entrypoint for configured-key validation and `createFramedSettingsMouseRouter()` for routing mouse input to a framed native settings list.

## 0.70.1

### Patch Changes

- df62c83: Fix duplicate option numbers in Plan mode questionnaires in TUI and RPC.
  Recognize complete sequences that use `1.` or `1)`, even with leading spaces.
  Keep the prefixes if removing them would leave a label with no visible text.
  Show predefined option numbers apart from the answer text on the TUI review
  page. Leave selected answers unchanged.

## 0.70.0

### Minor Changes

- cf7b63d: Put editor widget names and short current count/state summaries in their divider lines. Remove duplicate body titles while retaining safety text, detail rows, privacy modes, and standalone RPC/tool output. In fullscreen Pi, click anywhere in a widget to collapse it to one named line, then click that line to restore the latest content. Preserve independent, session-local disclosure through updates without taking editor focus, changing domain data, or stopping background work. Existing owner controls provide keyboard restoration; regular-mode mouse input remains terminal-owned.
  
  The Kit minor release supplies the named widget state and publisher disclosure APIs. Changesets raises all adopting consumers' Kit dependency floors in the same Version PR. Publish and verify the exact Kit artifact before its consumers.

## 0.69.1

### Patch Changes

- 4f79c28: Prevent exponential regular-expression backtracking when building search metadata for Markdown documents with long whitespace or list-marker prefixes.

## 0.69.0

### Minor Changes

- 6c76ef1: Report inline Plan questions, Notes template editing, and Progress settings as waiting for user input on supported Pi hosts and terminals. Add optional consumer-owned blocked metadata to Kit custom interactions and questionnaires without marking loaders or changing RPC and print behavior. Settle host-disposed interactions and drain their work without interrupting native reset or restoring stale editor drafts.

### Patch Changes

- 54f2700: Preserve fullscreen viewport capture through custom list wrappers so default and configured paging keys reach the focused list. Keep native transcript search, unrelated overlays, free-text modes, paste, and hard cancellation unchanged. Filter Kit key hints according to each screen's capture policy.
  
  Update Recall and File Context to the current Kit dependency range. The selected consumer releases require the fixed Kit patch through Changesets dependency-floor updates.

## 0.68.1

### Patch Changes

- 9d3e0d7: Prevent passive UI timers from keeping Node alive while preserving status expiry, settings reloads, paste handling, and cleanup.

## 0.68.0

### Minor Changes

- a21d39b: Add opt-in editor status presentation helpers for stable snapshot publication, session-local view controls, and bounded whole-snapshot collections. Keep the existing EditorStatusWidget API unchanged.
  
  Retain visible Progress, Subagents, and Herdr widgets during updates. Add bounded summaries, manual view and item controls, and explicit one-shot compaction policies to Progress and Subagents without changing task state or persistent defaults. Preserve Progress completion retention and keep Herdr observation policies local. Keep tree navigation and manual context compaction separate from response-cycle tracking.

### Patch Changes

- f68aa54: Use Pi TUI's public terminal-sequence helper when checking selected-label visibility, including cursor markers. Remove the unused internal selection controller from the package output without changing public exports.
- b062d21: Keep choice names, current markers, and settings values readable at narrow terminal widths with explicit truncation and full selected context. Add searchable-choice result counts, preserve browse names beside long status text, and allow compact browse search recovery without focusing a hidden input.

## 0.67.0

### Minor Changes

- 57eeae7: Add the opt-in `createFullscreenHandoff()` resource and native test harness. Share terminal entry/exit drain, cancellation-safe restoration, keyboard-protocol recovery, owned overlay handling, and cleanup errors through public Pi TUI APIs. Keep ordinary Kit interactions unchanged.
  
  Use the resource in Starship's configuration chat and BTW's multi-screen workspace. Keep each extension's input policy, layouts, domain state, permissions, and persistence local. BTW now waits for native input drain before entry. Changesets raises both consumer floors to the Kit API release; dependent publication requires its exact registry artifact.

## 0.66.0

### Minor Changes

- 077137a: Add optional in-place full-source Copy to review screens, standalone document reviews, and exact browse-detail documents through consumer-owned callbacks.
  
  Preserve existing completion and confirmation contracts. Filter effective copy hints, keep search and standard actions first, drain accepted work on exit, and report retryable failures without exposing source-bearing callback errors. RPC never exposes or invokes Copy; no clipboard transport is included.
- 9f80b89: Expose typed bounded-frame row mappings and configured-key canonicalization while retaining existing frame output and native input ownership.
  
  Use native fake-cursor markers for masked input so hardware-cursor mode does not draw a second cursor, and keep secret rendering within zero or invalid width bounds.
  
  New frame and key APIs are prepared before consumer adoption; protocol-overlap, global availability, and a second paste parser remain deferred.

### Patch Changes

- efc474c: Keep selected rows, descriptions, and empty-search guidance usable in clipped selectors. Omit interaction hints for keys owned by Pi's native host while preserving document-local search, editing, cancellation, and asynchronous settlement.

## 0.65.6

### Patch Changes

- 8b5e7bb: Rebuild task-loader cancellation hint colors after theme invalidation and bound loader output at narrow or unusable widths. Preserve cancellation bindings and task cleanup behavior.

## 0.65.5

### Patch Changes

- 6a2f900: Drain asynchronous custom-component creation after early host completion, dispose late components exactly once, and abort interaction work immediately on accepted completion without turning completion-triggered factory or cleanup cancellation into an error. Suppress delayed fallback error notifications after interaction or task ownership ends, and keep review rendering within zero-width and non-finite display bounds.
- 80eef72: Flatten the sync manager: expose reviewed Pull, Push, History, and Diagnostics directly, move destination and catalog management into searchable Settings, and show conflict/access recovery only when applicable. Preserve existing commands, automation policies, and safety confirmations.
  
  Require the TUI Kit patch that preserves Settings search and cursor across refreshes, including queries that match printable keybindings.
  
  Preserve Settings search and cursor across successful refreshes in TUI Kit, and restore Settings and Choice queries as sanitized pasted content without dispatching printable keybindings.

## 0.65.3

### Patch Changes

- 178e2e4: Request a render after deferred custom-answer submission, and isolate answer and note editor generations so earlier asynchronous callbacks cannot overwrite a later edit. Preserve pending key-release delivery to its owning editor and dispose retired editor instances after their key cycles drain.

## 0.65.2

### Patch Changes

- 000bd50: Use Pi's publicly configured custom editor factory for TUI questionnaire answers and notes. Custom editors own editing and submission keys, while Ctrl+C remains hard cancellation and the main prompt editor stays untouched. Preserve raw expanded drafts, fragmented paste safety, default-editor and non-TUI behavior, and release questionnaire-owned editor instances when the interaction ends.
  
  Honor custom editor submission values without replacing intentional normalization with the original draft, and retain editor-owned key-release cycles across answer and note transitions.

## 0.65.1

### Patch Changes

- e6db042: Share internal standalone-interaction error reporting while preserving the original callback await timing, runner-owned lifecycle checks, typed outcomes, notification labels, and sanitizers.

## 0.65.0

### Minor Changes

- 9ad07cf: Add focused interaction subpaths and standalone document-review and multi-select runners with lifecycle-safe TUI and RPC adaptation.

## 0.64.0

### Minor Changes

- 9df8964: Expose lazy Mermaid Markdown renderer preparation and a synchronous final-message transformer from the package root and the focused `/markdown` subpath.

## 0.63.1

### Patch Changes

- d365daa: Publish and document Diff 9 as the runtime dependency used for text comparisons.

## 0.63.0

### Minor Changes

- 393783f: Add standard-screen mouse routing, compatible thinking-selector save bindings, bounded intraline diff emphasis, searchable live choices, editable input prefill, and a TUI-only masked secret interaction.

### Patch Changes

- 845bb04: Keep optimistic setting values stable when an older rejected save requests the same value as a newer queued change.

## 0.62.0

### Minor Changes

- 6b1e009: Add searchable default-aware selectors with current/default markers and effective Ctrl+S save-default actions.

### Patch Changes

- 4485b49: Fix forwarded selector submissions, accurate shortcut hints across legacy and extended keyboard protocols, and thinking-level descriptions.

## 0.61.0

### Minor Changes

- 317f7bd: Expose a stateless bounded-frame renderer with caller-owned row priorities, and reuse it in standard menus without changing their input or save lifecycle.

## 0.60.0

### Minor Changes

- fc6fab5: Add opt-in search to review screens and browse detail views.
  
  Export multiline terminal-document sanitization and cell-aware hard-wrapping helpers.

### Patch Changes

- 636fd3c: Keep stored document-search queries bounded and deduplicate wrapped Markdown table results by logical cell occurrences.

## 0.59.0

### Minor Changes

- 40182e5: Add a width-safe `EditorStatusWidget` presentation frame for passive status and progress rows near Pi's editor.

## 0.58.2

### Patch Changes

- 663f72a: Keep framed choices, settings, searchable inputs, and review pagination usable within Pi's available terminal rows.

## 0.58.1

### Patch Changes

- 78276b0: Keep standard menu frames within the live terminal height while preserving actionable rows and exit hints.
- dc9802e: Keep Ctrl+C available as a hard-cancel input when configurable cancellation bindings are remapped.

## 0.58.0

### Minor Changes

- b9eba3a: Add a width-safe `HorizontalRule` component with inset, labeled, aligned, sanitized, and callback-styled rendering.
  Use themed top and bottom rules consistently across every standard TUI screen.

## 0.57.1

### Patch Changes

- 8540d0f: Simplify single-question TUI questionnaires with a plain header and immediate answer submission while retaining tabbed Review for multiple questions.

## 0.57.0

### Minor Changes

- 6574232: Add a generic lifecycle-safe questionnaire runner for TUI and RPC interactions.

### Patch Changes

- cddc265: Keep questionnaire hints visible at narrow widths and omit conflicting additive page keys.

## 0.56.1

### Patch Changes

- f47364f: Defer syntax highlighter initialization until a code review first requests it.

## 0.56.0

### Minor Changes

- 8bead31: Expose lightweight terminal-text and interaction-hints subpaths without loading the full Kit runtime.

## 0.55.0

### Minor Changes

- 3176172: Add opt-in Markdown document rendering with terminal-friendly LaTeX and lazy, width-safe Unicode Mermaid diagrams.

## 0.54.1

### Patch Changes

- 11bdf1e: Update runtime dependencies for chat networking, Starship TOML parsing, and TUI syntax highlighting.

## 0.54.0

### Minor Changes

- 83cdb0d: Add a display-only terminal sanitizer for specialized extension components.
- 7ee5e48: Add optional TUI search to declarative choice screens while keeping RPC deterministic.

## 0.53.0

### Minor Changes

- 4a0358b: Add exact text, code, and diff documents to read-only browse item details while preserving legacy prose behavior.
- 93b507b: Add confirmation-only Live Choice gating so a row can reject its primary action while keeping shortcuts available, with explanatory TUI and RPC presentation and full-disabled precedence.

## 0.52.0

### Minor Changes

- 736ca9e: Add a standalone live-choice interaction, shared choice-selection behavior, and generic interaction-hint formatting.

## 0.51.0

### Minor Changes

- 965f52e: Add disabled reasons and adaptive, ellipsis-safe labels for action rows in TUI and RPC menus.

## 0.50.0

### Minor Changes

- 2d79365: Add `runConfirmation()` with distinct Confirmed, Back, Close, Stale, Unsupported, and Error outcomes across TUI and RPC adapters.
