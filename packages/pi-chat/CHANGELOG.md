# @narumitw/pi-chat

## 0.1.26

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.1.25

### Patch Changes

- [#2380](https://github.com/narumiruna/pi-extensions/pull/2380) [`3a4cda3`](https://github.com/narumiruna/pi-extensions/commit/3a4cda35aecf3de29a84d04d52b9c1757e89af50) Thanks [@narumiruna](https://github.com/narumiruna)! - Reuse Pi's output limits in AgentFS and its text extraction helper in AgentFS, Chrome DevTools, Starship, and Sync. Keep the existing text separators and truncation notices. Share cancellation handling between Chat's room and directory network operations.
- Updated dependencies [[`f830362`](https://github.com/narumiruna/pi-extensions/commit/f830362deb079215b7b76ec9835ff57c738f9119), [`cabdf09`](https://github.com/narumiruna/pi-extensions/commit/cabdf098c0ed3ac21f61016a2e56575bc8dbf295)]:
  - @narumitw/pi-tui-kit@0.80.1

## 0.1.24

### Patch Changes

- [#2346](https://github.com/narumiruna/pi-extensions/pull/2346) [`4b6d41a`](https://github.com/narumiruna/pi-extensions/commit/4b6d41a843f584deac1556be0fedc0712111a04e) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove dedicated Help actions from slash command menus and submenus. Existing direct `help` subcommands and Status actions remain available.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.1.23

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.1.22

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.1.21

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.1.20

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.1.19

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.1.18

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.1.17

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.1.16

### Patch Changes

- 536b35b: Update AgentFS to Turso 0.8.4 and Chat to HyperDHT 6.37.0.

## 0.1.15

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.1.14

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.1.13

### Patch Changes

- cf7b63d: Put editor widget names and short current count/state summaries in their divider lines. Remove duplicate body titles while retaining safety text, detail rows, privacy modes, and standalone RPC/tool output. In fullscreen Pi, click anywhere in a widget to collapse it to one named line, then click that line to restore the latest content. Preserve independent, session-local disclosure through updates without taking editor focus, changing domain data, or stopping background work. Existing owner controls provide keyboard restoration; regular-mode mouse input remains terminal-owned.
  
  The Kit minor release supplies the named widget state and publisher disclosure APIs. Changesets raises all adopting consumers' Kit dependency floors in the same Version PR. Publish and verify the exact Kit artifact before its consumers.
- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.1.12

### Patch Changes

- 45401e4: Update runtime dependencies within supported peer dependency ranges.

## 0.1.11

### Patch Changes

- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 0.1.10

### Patch Changes

- 9d3e0d7: Allow Pi to exit while inactivity reminders, early Chat discovery refreshes, acknowledged Herdr subscriptions, or Fleet listeners are idle. Preserve active request sockets, message delivery, cancellation, and cleanup.
- Updated dependencies [9d3e0d7]
  - @narumitw/pi-tui-kit@0.68.1

## 0.1.9

### Patch Changes

- 209ff7a: Use Pi TUI Kit's existing `EditorStatusWidget` for passive editor widgets. Share the muted separator and terminal-width bounds while retaining extension-owned content, refresh scheduling, cleanup, and RPC behavior. Sanitize untrusted display values before styling and wrapping without changing raw payloads.

## 0.1.8

### Patch Changes

- 2246daa: Update runtime dependencies for D-Bus, peer networking, and tracing.

## 0.1.7

### Patch Changes

- 8abd5b7: Keep generated extension runtime graphs inside Pi's Jiti-loaded TypeScript path to avoid duplicate peer-runtime evaluation during startup. Add measured generated runtimes for Context Management, Herdr, and TypeSafe Search.

## 0.1.6

### Patch Changes

- 5333554: Promote the extensions to the stable lifecycle and remove their experimental warnings.
  
  Pi Fleet no longer asks for separate experimental consent before its existing launch and join confirmations.

## 0.1.5

### Patch Changes

- Updated dependencies [40182e5]
  - @narumitw/pi-tui-kit@0.59.0

## 0.1.4

### Patch Changes

- 3346683: Publish generated lazy chunks at the JavaScript paths referenced by each extension runtime so deferred menus and implementations load correctly through Pi's Jiti loader.
- Updated dependencies [b9eba3a]
  - @narumitw/pi-tui-kit@0.58.0

## 0.1.3

### Patch Changes

- dc4f90e: Load each extension from a generated source-mapped Jiti runtime while preserving first-use feature boundaries.

## 0.1.2

### Patch Changes

- 11bdf1e: Update runtime dependencies for chat networking, Starship TOML parsing, and TUI syntax highlighting.
- Updated dependencies [11bdf1e]
  - @narumitw/pi-tui-kit@0.54.1

## 0.1.1

### Patch Changes

- fa9c938: Reduce idle startup imports by loading Goal presentation, Chat networking and UI, and Sync operation-specific modules only when their routes require them.

## 0.1.0

### Minor Changes

- cba2be9: Replace full-mesh chat with signed, duplicate-suppressing gossip and add an estimated P2P public-room browser.
- 5554261: Add the experimental Pi Chat extension for ephemeral DHT-discovered peer-to-peer developer chat.

### Patch Changes

- Updated dependencies [2d79365]
  - @narumitw/pi-tui-kit@0.50.0
