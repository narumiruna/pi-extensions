# Package source comment review

The [ratchet](../source-comments.md) parsed all 1,085 source files in 41 packages.
This pass started **after** the first 168 removals from `1015d8482`.
It reviewed the remaining 763 comments in 258 files. No files were skipped.

The review removed 678 comments from 245 files and retained 85 in 29 files.
Comment-only lines fell from 842 to 80, a saving of **762 lines**.
The removals comprised 419 line comments, 255 JSDoc blocks and four other
block comments. Five inline removals saved no lines. The source files are
790 lines shorter because 27 empty blocks collapsed and one blank line was
also removed.

## Verification

- The syntax trees and non-comment tokens matched in all 245 changed files.
  For CSS, the token comparison and esbuild output both matched.
- The 93 generated declaration files for AgentFS, OTel and TUI Kit had
  identical TypeScript syntax trees before and after the build, excluding comments.
- The ratchet, `prek run check-source-comments --all-files`, `git diff --check`
  and `npm run check` passed. In a temporary repository, the hook accepted
  retained text and rejected an addition, a replacement and baseline growth.
- `npm test` ran the full suite: 26,334 passed, 22 skipped and none failed.

## Decisions and follow-up

No new ADR was needed. Only [0014](../adr/0014-pi-starship-reviewed-settings.md) (lock recovery and races with
external writers) and [0027](../adr/0027-pi-illustrate-preview-lifetime.md) (validation of externally edited session
records) needed more context. The review reused the following ADRs without further edits:

- Settings, session ownership and interaction: [0003](../adr/0003-pi-sync-v3-settings-model.md),
  [0004](../adr/0004-pi-sync-portable-selection-policy.md),
  [0013](../adr/0013-pi-goal-hidden-continuations.md),
  [0016](../adr/0016-pi-starship-display-values.md),
  [0017](../adr/0017-pi-starship-configuration-chat.md),
  [0018](../adr/0018-pi-tui-kit-custom-interaction-cleanup.md),
  [0020](../adr/0020-pi-accounts-session-auth-ownership.md),
  [0023](../adr/0023-pi-goal-managed-run-publication.md),
  [0024](../adr/0024-pi-plan-mode-interaction-history.md),
  [0025](../adr/0025-pi-files-scope-notice-recovery.md),
  [0028](../adr/0028-pi-codex-imagegen-native-cursor.md),
  [0029](../adr/0029-pi-btw-reachable-shortcuts.md),
  [0031](../adr/0031-pi-sync-interactive-transfer-approval.md),
  [0040](../adr/0040-session-owned-ui.md),
  [0043](../adr/0043-pi-notes-input-priority.md),
  [0045](../adr/0045-tui-input-and-rendered-rows.md),
  [0046](../adr/0046-settings-save-order.md),
  [0048](../adr/0048-transition-ownership.md).
- Observation, display and external services: [0019](../adr/0019-pi-usage-report-ownership.md),
  [0021](../adr/0021-pi-notify-teams-workflow-contract.md),
  [0022](../adr/0022-pi-otel-durable-observation-boundary.md),
  [0026](../adr/0026-pi-inline-image-overlay.md),
  [0033](../adr/0033-pi-inspect-historical-replay.md),
  [0038](../adr/0038-pi-statusline-optional-status-metadata.md),
  [0042](../adr/0042-pi-lsp-request-lifetime.md),
  [0044](../adr/0044-pi-analytics-complete-records.md).
- Execution and compaction: [0030](../adr/0030-pi-subagents-exact-child-model.md),
  [0032](../adr/0032-pi-agentfs-virtual-file-identity.md),
  [0050](../adr/0050-pi-codex-compact-issuer-boundary.md),
  [0051](../adr/0051-pi-codex-compact-async-adoption.md),
  [0053](../adr/0053-pi-codex-compact-native-handoff.md).

[Issue #2352](https://github.com/narumiruna/pi-extensions/issues/2352)
covers native settings hints. The table links to 45 **local issue drafts**,
not filed issues. The settings row draft is shared by four packages.
The [Fireworks guide](../../packages/pi-usage/docs/providers/fireworks.md)
now explains why a missing money component counts as zero.

| Package with comments | Reviewed | Removed | Kept | Local issue drafts |
| --- | ---: | ---: | ---: | --- |
| pi-accounts | 15 | 15 | 0 | [lockfile adapter](../issues/pi-accounts-lockfile-adapter.md), [session actions](../issues/pi-accounts-session-actions.md) |
| pi-agentfs | 13 | 11 | 2 | [SDK workspace](../issues/pi-agentfs-sdk-workspace.md), [tool registration](../issues/pi-agentfs-tool-registration.md) |
| pi-btw | 46 | 43 | 3 | [model save mount](../issues/pi-btw-model-save-mount.md), [narrow editor](../issues/pi-btw-narrow-editor.md), [OpenCode attribution](../issues/pi-btw-opencode-attribution.md), [workspace composition](../issues/pi-btw-workspace-composition.md) |
| pi-caffeinate | 2 | 2 | 0 | [Linux display inhibition](../issues/pi-caffeinate-linux-display-inhibition.md) |
| pi-chat | 1 | 1 | 0 | — |
| pi-chrome-devtools | 10 | 10 | 0 | [Windows launch](../issues/pi-chrome-devtools-windows-launch.md), [Windows screenshot replacement](../issues/pi-chrome-devtools-windows-screenshot-replace.md) |
| pi-codex-compact | 25 | 25 | 0 | [structured rejections](../issues/pi-codex-compact-structured-rejections.md) |
| pi-codex-imagegen | 30 | 30 | 0 | [session lifetime](../issues/pi-codex-imagegen-session-lifetime.md) |
| pi-context-management | 1 | 1 | 0 | — |
| pi-files | 54 | 54 | 0 | [legacy write paths](../issues/pi-files-legacy-write-paths.md), [native fields](../issues/pi-files-native-fields.md), [scope overlays](../issues/pi-files-scope-overlays.md), [settings rows](../issues/pi-progress-native-settings-rows.md) |
| pi-firecrawl | 2 | 2 | 0 | [settings hints](../issues/pi-firecrawl-settings-hints.md) |
| pi-goal | 26 | 26 | 0 | — |
| pi-illustrate | 73 | 20 | 53 | [unitless lengths](../issues/pi-illustrate-unitless-lengths.md) |
| pi-inline | 31 | 26 | 5 | [fullscreen input](../issues/pi-inline-fullscreen-input.md), [native rendering](../issues/pi-inline-native-rendering.md), [transformer registration](../issues/pi-inline-transformer-registration.md), [settings rows](../issues/pi-progress-native-settings-rows.md) |
| pi-inspect | 34 | 25 | 9 | [entry count](../issues/pi-inspect-entry-count.md) |
| pi-lsp | 8 | 8 | 0 | [diagnostic timing](../issues/pi-lsp-diagnostic-timing.md) |
| pi-notes | 10 | 9 | 1 | [printable keys](../issues/pi-notes-printable-keys.md), [prompt cancellation](../issues/pi-notes-prompt-cancellation.md) |
| pi-notify | 49 | 47 | 2 | [LINE message IDs](../issues/pi-notify-line-message-ids.md), [settings rows](../issues/pi-progress-native-settings-rows.md) |
| pi-otel | 29 | 29 | 0 | [ambient headers](../issues/pi-otel-ambient-headers.md), [durable observer close](../issues/pi-otel-durable-observer-close.md) |
| pi-plan-mode | 21 | 21 | 0 | [question abort](../issues/pi-plan-mode-question-abort.md), [session append](../issues/pi-plan-mode-session-append.md) |
| pi-progress | 17 | 17 | 0 | [native settings rows](../issues/pi-progress-native-settings-rows.md), [status enum](../issues/pi-progress-status-enum.md) |
| pi-stamp | 6 | 6 | 0 | — |
| pi-starship | 25 | 25 | 0 | [configuration input](../issues/pi-starship-configuration-input.md), [edit preview](../issues/pi-starship-edit-preview.md), [footer wrapping](../issues/pi-starship-footer-wrapping.md) |
| pi-statusline | 2 | 2 | 0 | — |
| pi-subagents | 28 | 27 | 1 | [native rendering](../issues/pi-subagents-native-rendering.md) |
| pi-sync | 35 | 33 | 2 | [dialog cancellation](../issues/pi-sync-dialog-cancellation.md), [setup guidance](../issues/pi-sync-setup-guidance.md), [startup timings](../issues/pi-sync-startup-timings.md) |
| pi-tui-kit | 131 | 126 | 5 | [menu context](../issues/pi-tui-kit-menu-context.md), [paste adapters](../issues/pi-tui-kit-paste-adapters.md), [questionnaire draft](../issues/pi-tui-kit-questionnaire-draft.md), [select list labels](../issues/pi-tui-kit-select-list-labels.md), [thinking save binding](../issues/pi-tui-kit-thinking-save-binding.md) |
| pi-usage | 39 | 37 | 2 | [virtual model detection](../issues/pi-usage-virtual-model-detection.md) |
| **Total** | **763** | **678** | **85** | |

## Retained comments

Locations are the first lines of comments **after** this pass. A row with
multiple line numbers gives the same reason for each location.

### 53 JavaScript type annotations

[Illustrate enables strict `checkJs`](../../packages/pi-illustrate/tsconfig.json).
`@typedef` declares named types, `@param` and `@returns` supply function
signatures, and `@type` constrains values or expressions. The ratchet treats a change to the prose of a mixed annotation
as a new comment.

| Type | File | Lines |
| --- | --- | --- |
| `@typedef` | [`packages/pi-illustrate/src/svg-css.mjs`](../../packages/pi-illustrate/src/svg-css.mjs#L4) | 4, 5, 6, 7 |
| `@typedef` | [`packages/pi-illustrate/src/svg-normalization.mjs`](../../packages/pi-illustrate/src/svg-normalization.mjs#L77) | 77 |
| `@param` | [`packages/pi-illustrate/src/render-limits.mjs`](../../packages/pi-illustrate/src/render-limits.mjs#L18) | 18, 25 |
| `@param` | [`packages/pi-illustrate/src/render-worker.mjs`](../../packages/pi-illustrate/src/render-worker.mjs#L7) | 7 |
| `@param` | [`packages/pi-illustrate/src/svg-css.mjs`](../../packages/pi-illustrate/src/svg-css.mjs#L20) | 20, 31, 46, 61, 67, 76, 117, 135, 151, 166, 213, 257, 287, 320, 330, 356, 368 |
| `@param` | [`packages/pi-illustrate/src/svg-normalization.mjs`](../../packages/pi-illustrate/src/svg-normalization.mjs#L78) | 78, 93, 109, 137, 149 |
| `@type` | [`packages/pi-illustrate/src/render-worker.mjs`](../../packages/pi-illustrate/src/render-worker.mjs#L17) | 17 |
| `@type` | [`packages/pi-illustrate/src/svg-css.mjs`](../../packages/pi-illustrate/src/svg-css.mjs#L69) | 69, 79, 81, 125, 139, 172, 200, 215, 259, 324, 327, 346, 349 |
| `@type` | [`packages/pi-illustrate/src/svg-normalization.mjs`](../../packages/pi-illustrate/src/svg-normalization.mjs#L98) | 98, 114, 118, 158, 160, 163, 165, 169, 179 |

### 24 Biome directives

Removing each directive in an isolated copy triggered its named rule.
The regular expressions match terminal control sequences or use a constructor
to avoid a literal escape character. Inspect uses focusable regions for
keyboard scrolling and positional keys for bounded or immutable records.

| Rule | File | Lines |
| --- | --- | --- |
| `noControlCharactersInRegex` | [`packages/pi-agentfs/src/renderers.ts`](../../packages/pi-agentfs/src/renderers.ts#L8) | 8 |
| `noControlCharactersInRegex` | [`packages/pi-btw/src/transcript-pager.ts`](../../packages/pi-btw/src/transcript-pager.ts#L936) | 936 |
| `noControlCharactersInRegex` | [`packages/pi-inline/src/external-link-marker.ts`](../../packages/pi-inline/src/external-link-marker.ts#L6) | 6 |
| `noControlCharactersInRegex` | [`packages/pi-inline/src/filelinks.ts`](../../packages/pi-inline/src/filelinks.ts#L10) | 10 |
| `noControlCharactersInRegex` | [`packages/pi-inline/src/hover-preview.ts`](../../packages/pi-inline/src/hover-preview.ts#L170) | 170 |
| `noControlCharactersInRegex` | [`packages/pi-inline/src/wikilinks.ts`](../../packages/pi-inline/src/wikilinks.ts#L9) | 9, 23 |
| `noControlCharactersInRegex` | [`packages/pi-inspect/src/privacy.ts`](../../packages/pi-inspect/src/privacy.ts#L10) | 10 |
| `noControlCharactersInRegex` | [`packages/pi-inspect/src/web/search.ts`](../../packages/pi-inspect/src/web/search.ts#L4) | 4, 6, 8 |
| `noControlCharactersInRegex` | [`packages/pi-notify/src/activity.ts`](../../packages/pi-notify/src/activity.ts#L8) | 8, 16 |
| `noControlCharactersInRegex` | [`packages/pi-subagents/src/display-text.ts`](../../packages/pi-subagents/src/display-text.ts#L5) | 5 |
| `noControlCharactersInRegex` | [`packages/pi-sync/src/ui/cancellable-operation.ts`](../../packages/pi-sync/src/ui/cancellable-operation.ts#L191) | 191 |
| `noControlCharactersInRegex` | [`packages/pi-sync/src/ui/file-selection.ts`](../../packages/pi-sync/src/ui/file-selection.ts#L309) | 309 |
| `noControlCharactersInRegex` | [`packages/pi-usage/src/statusline-display.ts`](../../packages/pi-usage/src/statusline-display.ts#L24) | 24 |
| `useRegexLiterals` | [`packages/pi-btw/src/workspace-layout.ts`](../../packages/pi-btw/src/workspace-layout.ts#L25) | 25 |
| `useRegexLiterals` | [`packages/pi-notes/src/template-editor.ts`](../../packages/pi-notes/src/template-editor.ts#L23) | 23 |
| `noNoninteractiveTabindex` | [`packages/pi-inspect/src/web/environment.tsx`](../../packages/pi-inspect/src/web/environment.tsx#L35) | 35 |
| `noNoninteractiveTabindex` | [`packages/pi-inspect/src/web/tool-explorer.tsx`](../../packages/pi-inspect/src/web/tool-explorer.tsx#L411) | 411 |
| `noArrayIndexKey` | [`packages/pi-inspect/src/web/environment.tsx`](../../packages/pi-inspect/src/web/environment.tsx#L57) | 57, 85 |
| `noArrayIndexKey` | [`packages/pi-inspect/src/web/recorded-content.tsx`](../../packages/pi-inspect/src/web/recorded-content.tsx#L28) | 28 |

### 2 TypeScript deprecation notices

- [`packages/pi-btw/src/btw.ts:104`](../../packages/pi-btw/src/btw.ts#L104):
  `@deprecated` flags `ResolvedBtwModel.auth` and points callers to registry authentication.
- [`packages/pi-usage/src/query.ts:538`](../../packages/pi-usage/src/query.ts#L538):
  `@deprecated` marks the ignored companion argument of `resolveUsageAuth` and directs callers to the options parameter.

### 6 public API contracts

The package exports and generated declarations expose these contracts.
The [AgentFS guide](../../packages/pi-agentfs/docs/integration.md) and
[Kit API guide](../../packages/pi-tui-kit/docs/api.md) cover the other
documented entry points, but not the details below. For OTel, the
[README](../../packages/pi-otel/README.md) and
[durable guide](../../packages/pi-otel/docs/durable.md) cover the public contracts.

| File and line | Information lost if deleted |
| --- | --- |
| [`packages/pi-agentfs/src/factory.ts:29`](../../packages/pi-agentfs/src/factory.ts#L29) | The package owns `installAgentfsLifecycle` and shares it between the CLI and SDK. |
| [`packages/pi-tui-kit/src/pi-selectors.ts:13`](../../packages/pi-tui-kit/src/pi-selectors.ts#L13) | `ModelSelectorItem.searchText` participates in fuzzy matching but is not displayed. |
| [`packages/pi-tui-kit/src/pi-selectors.ts:33`](../../packages/pi-tui-kit/src/pi-selectors.ts#L33) | `RunModelSelectorOptions.lines` appears above search. |
| [`packages/pi-tui-kit/src/questionnaire.ts:23`](../../packages/pi-tui-kit/src/questionnaire.ts#L23) | `QuestionnaireAnswer.optionIndex` is one-based, not a zero-based array index. |
| [`packages/pi-tui-kit/src/testing/fullscreen-harness.ts:11`](../../packages/pi-tui-kit/src/testing/fullscreen-harness.ts#L11) | The `/testing` export `FullscreenTerminal` runs real TUI dispatch without stdin, stdout or a CLI. |
| [`packages/pi-tui-kit/src/types.ts:3`](../../packages/pi-tui-kit/src/types.ts#L3) | `MenuContext` describes the common capabilities across Pi versions. |
