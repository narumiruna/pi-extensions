# @narumitw/pi-files

## 0.5.4

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.5.3

### Patch Changes

- [#2387](https://github.com/narumiruna/pi-extensions/pull/2387) [`25e5de1`](https://github.com/narumiruna/pi-extensions/commit/25e5de1da7e7b555f9244acfbbacb7db4f7d8276) Thanks [@narumiruna](https://github.com/narumiruna)! - Match Pi 1.11's handling of leading `@` and Unicode spaces in file paths. Require an existing file for scoped edits so Pi cannot select a different spelling of a missing target.

- [#2382](https://github.com/narumiruna/pi-extensions/pull/2382) [`d75c3f9`](https://github.com/narumiruna/pi-extensions/commit/d75c3f952e807ae90bf85b8cabb7403b25560881) Thanks [@narumiruna](https://github.com/narumiruna)! - Use Pi's text extraction helper in Codex Compact, Codex Voice, Illustrate, and Starship without changing separators. Files uses Pi's page navigation when available and keeps the same keybindings and page size on older hosts. Subagents uses Pi's RPC types and model output limits.
- Updated dependencies [[`f830362`](https://github.com/narumiruna/pi-extensions/commit/f830362deb079215b7b76ec9835ff57c738f9119), [`cabdf09`](https://github.com/narumiruna/pi-extensions/commit/cabdf098c0ed3ac21f61016a2e56575bc8dbf295)]:
  - @narumitw/pi-tui-kit@0.80.1

## 0.5.2

### Patch Changes

- [#2346](https://github.com/narumiruna/pi-extensions/pull/2346) [`4b6d41a`](https://github.com/narumiruna/pi-extensions/commit/4b6d41a843f584deac1556be0fedc0712111a04e) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove dedicated Help actions from slash command menus and submenus. Existing direct `help` subcommands and Status actions remain available.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.5.1

### Patch Changes

- Add snapshots only when Pi is idle with no pending messages. If a steering or follow-up message skips queued context, Pi Files asks before attaching it to a later prompt. External editing now requires project trust. ([#2302](https://github.com/narumiruna/pi-extensions/pull/2302) by [@narumiruna](https://github.com/narumiruna))

  Keep literal filenames and nested Git history aligned with the selected file. Fix navigation in large hunks and additions beginning with `++`. Clarify how to open a file from a fullscreen link.

## 0.5.0

### Minor Changes

- **Pi Files 0.x behavior change:** Clicking a file link now uses Pi's normal link handler instead of opening the Pi Files viewer. Use `/files open <path>` to read a project file inside Pi without Pi Inline. ([#2294](https://github.com/narumiruna/pi-extensions/pull/2294) by [@narumiruna](https://github.com/narumiruna))

  With both extensions updated, click 📄 next to a project file in fullscreen mode and choose **Copy path** or **Open in window**. Pi Inline still copies the original Markdown destination immediately when no viewer is available.

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.4.1

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.4.0

### Minor Changes

- d8cb72e: Read a project text file in a searchable, read-only floating window with `/files open <path>` or by clicking a local Markdown link in a fullscreen message. Viewing a file does not queue context or change edit permissions. Dragging from inside a file window keeps selection and copying inside its borders.
  
  Floating document reviews leave space for the standard editor and footer when possible. In fullscreen mode, click a floating document review or the editor to switch focus. You can type and send prompts without closing the file viewer. Use the title bar to minimize, maximize, restore, or close the review. An accent-colored border and bold title show when the review has focus, as in Pi BTW. The optional `focusShortcut` is unbound by default. Set or clear it for file viewers under `/files` → Settings → Viewer focus shortcut.

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.3.6

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.3.5

### Patch Changes

- 7f103ae: Preserve native cursor placement, undo, and kill/yank behavior in the Files picker, path dialogs, and Settings shortcut field on Pi 1.8. Keep text masking and click-to-position without changing the raw draft.

## 0.3.4

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.3.3

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.3.2

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.3.1

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.3.0

### Minor Changes

- 72f4339: **Breaking change:** `/files` is now the only Pi Files slash command. Replace `/file-context` with `/files` and `/file-context browse` with `/files browse` or the unchanged browser shortcut. For `/file-context remove`, use **Review queued context** in `/files` and remove the snapshot from the next prompt. For `/edit-scope` or `/scope`, use **Manage edit scope** in `/files`. Replace their `off` routes with `/files off` or **End restriction** in scope management.
  
  Update scripts, shortcuts that send command text, and saved instructions: removed slash commands can be sent to the model as prompts.
  
  Settings files, quote format, and version-1 scope snapshots stay unchanged. New active and blocked scope notices point to `/files` without rewriting historical notices.

## 0.2.2

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.2.1

### Patch Changes

- cf7b63d: Put editor widget names and short current count/state summaries in their divider lines. Remove duplicate body titles while retaining safety text, detail rows, privacy modes, and standalone RPC/tool output. In fullscreen Pi, click anywhere in a widget to collapse it to one named line, then click that line to restore the latest content. Preserve independent, session-local disclosure through updates without taking editor focus, changing domain data, or stopping background work. Existing owner controls provide keyboard restoration; regular-mode mouse input remains terminal-owned.
  
  The Kit minor release supplies the named widget state and publisher disclosure APIs. Changesets raises all adopting consumers' Kit dependency floors in the same Version PR. Publish and verify the exact Kit artifact before its consumers.
- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.2.0

### Minor Changes

- 1adf006: Introduce Pi Files with one `/files` manager for file context and independent native edit restrictions. Preserve dedicated compatibility commands, both user settings stores, immutable snapshots, branch-owned scope entries, and historical notice identities. Document migration from the archived predecessors without co-loading guards.

## 0.1.0

### Minor Changes

- Merge File Context and Edit Scope into one independently installable extension with a `/files` manager, common settings, and combined status. Keep context selection and edit permission independent.
- Preserve the dedicated compatibility commands, context workflows, native-tool guard, settings filenames, branch-owned scope entries, original entry IDs, and historical model notices.
- Archive both predecessor packages in the repository and document migration without co-loading. This release intent does not authorize publication or npm deprecation notices.
