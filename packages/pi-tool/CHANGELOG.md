# @narumitw/pi-tool

## 0.4.14

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.4.13

### Patch Changes

- [#2346](https://github.com/narumiruna/pi-extensions/pull/2346) [`4b6d41a`](https://github.com/narumiruna/pi-extensions/commit/4b6d41a843f584deac1556be0fedc0712111a04e) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove dedicated Help actions from slash command menus and submenus. Existing direct `help` subcommands and Status actions remain available.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.4.12

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.4.11

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.4.10

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.4.9

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.4.8

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.4.7

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.4.6

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.4.5

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.4.4

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.4.3

### Patch Changes

- cf7b63d: Put editor widget names and short current count/state summaries in their divider lines. Remove duplicate body titles while retaining safety text, detail rows, privacy modes, and standalone RPC/tool output. In fullscreen Pi, click anywhere in a widget to collapse it to one named line, then click that line to restore the latest content. Preserve independent, session-local disclosure through updates without taking editor focus, changing domain data, or stopping background work. Existing owner controls provide keyboard restoration; regular-mode mouse input remains terminal-owned.
  
  The Kit minor release supplies the named widget state and publisher disclosure APIs. Changesets raises all adopting consumers' Kit dependency floors in the same Version PR. Publish and verify the exact Kit artifact before its consumers.
- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.4.2

### Patch Changes

- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 0.4.1

### Patch Changes

- 9d3e0d7: Unreference passive refresh, debounce, expiry, and background startup timers so they do not keep the host process alive when other work has stopped. Keep normal cancellation and resource cleanup unchanged.
- Updated dependencies [9d3e0d7]
  - @narumitw/pi-tui-kit@0.68.1

## 0.4.0

### Minor Changes

- 808606a: Group the tool widget by Built-in, MCP, and Extension, and include script-callable tools, including MCP tools configured for codemode. Summarize MCP tools by namespace and Extension tools by source entrypoint to keep large catalogs compact, with tool counts and aggregate Extension exposure markers.

## 0.3.3

### Patch Changes

- 9f80b89: Reuse published Kit interaction ownership for native Progress and Subagents settings while preserving ordered saves, rollback, and durable-save recovery after the screen closes.
  
  Share passive widget framing in Subagents, Tool, Plan Mode, and Cache Hit Monitor. Keep domain rendering and lifecycle ownership local, bound narrow and invalid widths, and retain lazy loading of Kit menus and other interactive APIs.
- 79aca63: Enable existing TUI document search in Starship effective/raw TOML reviews, Recall non-destructive message previews, and Tool exact detail documents.
  
  Use a verified published Kit search release without changing raw content, persistence, confirmation, navigation, or RPC pagination. New Kit copy APIs remain outside these consumer changes.
- Updated dependencies [077137a]
- Updated dependencies [9f80b89]
- Updated dependencies [efc474c]
  - @narumitw/pi-tui-kit@0.66.0

## 0.3.2

### Patch Changes

- 8abd5b7: Keep generated extension runtime graphs inside Pi's Jiti-loaded TypeScript path to avoid duplicate peer-runtime evaluation during startup. Add measured generated runtimes for Context Management, Herdr, and TypeSafe Search.

## 0.3.1

### Patch Changes

- Updated dependencies [40182e5]
  - @narumitw/pi-tui-kit@0.59.0

## 0.3.0

### Minor Changes

- cf4a5c9: Add a default-off active-tool widget with `/tool` and `pi-tool.json` controls.

### Patch Changes

- 3346683: Publish generated lazy chunks at the JavaScript paths referenced by each extension runtime so deferred menus and implementations load correctly through Pi's Jiti loader.
- Updated dependencies [b9eba3a]
  - @narumitw/pi-tui-kit@0.58.0

## 0.2.3

### Patch Changes

- dc4f90e: Load each extension from a generated source-mapped Jiti runtime while preserving first-use feature boundaries.

## 0.2.2

### Patch Changes

- 17426ab: Use Pi TUI Kit's standard browse screen for searchable tool details while preserving exact schema formatting and command behavior.

## 0.2.1

### Patch Changes

- c3ce1c5: Preserve nested parameter-schema indentation in TUI and RPC tool details.
- Updated dependencies [4a0358b]
- Updated dependencies [93b507b]
  - @narumitw/pi-tui-kit@0.53.0

## 0.2.0

### Minor Changes

- 6a03229: Add a read-only `/tool` catalog for browsing configured tools, their exposed metadata, and effective active prompt snippets.
