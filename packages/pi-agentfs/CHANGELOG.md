# @narumitw/pi-agentfs

## 0.2.20

### Patch Changes

- [#2377](https://github.com/narumiruna/pi-extensions/pull/2377) [`3b626b2`](https://github.com/narumiruna/pi-extensions/commit/3b626b2a0393e6ab0d18058961d5a5e7b8d8d772) Thanks [@narumiruna](https://github.com/narumiruna)! - Use a private Chord IPC channel for each standard Node.js Pi subagent instead of opening a local TCP listener. Other launchers continue to use authenticated loopback TCP on demand. Preserve the existing tools, message limits, and retry behavior.
  
  Reuse Pi's output limits and text extraction in AgentFS, Chrome DevTools, Starship, Subagents, and Sync. Share cancellation handling across Chat's network operations and preserve split Unicode output in Subagents.

## 0.2.19

### Patch Changes

- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.2.18

### Patch Changes

- Update the runtime dependencies for Pi AgentFS (`just-bash` 3.6.4), Pi Inspect (`@radix-ui/react-collapsible` 1.2.4), Pi Starship (`re2js` ^2.11.0), Pi Subagents (`ignore` ^7.0.18), Pi Sync (`minimatch` ^11.0.13), and Pi TUI Kit (`highlight.js` 11.13.0). ([#2318](https://github.com/narumiruna/pi-extensions/pull/2318) by [@narumiruna](https://github.com/narumiruna))
- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.1](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0791)

## 0.2.17

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.2.16

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.2.15

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.2.14

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.2.13

### Patch Changes

- 6197738: Load the AgentFS database workspace only when opted in and load the shell interpreter only when the `bash` tool runs. Keep tool registration, SDK readiness, and host fallback protections unchanged.

## 0.2.12

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.2.11

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.2.10

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.2.9

### Patch Changes

- 536b35b: Update AgentFS to Turso 0.8.4 and Chat to HyperDHT 6.37.0.

## 0.2.8

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.2.7

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.2.6

### Patch Changes

- 25eef0a: Update the runtime libraries for AgentFS shell execution, Langfuse trace export, Starship pattern matching, subagent ignore rules, and sync daemon XML parsing and glob matching.

## 0.2.5

### Patch Changes

- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.2.4

### Patch Changes

- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 0.2.3

### Patch Changes

- Updated dependencies [a21d39b]
- Updated dependencies [f68aa54]
- Updated dependencies [b062d21]
  - @narumitw/pi-tui-kit@0.68.0

## 0.2.2

### Patch Changes

- Updated dependencies [57eeae7]
  - @narumitw/pi-tui-kit@0.67.0

## 0.2.1

### Patch Changes

- 4a266d6: Update the Turso database dependency to 0.8.3 and the Langfuse runtime dependencies to 6.0.1.

## 0.2.0

### Minor Changes

- e31b3b7: Add an opt-in AgentFS file workspace with shared read, write, edit, and restricted just-bash tools, CLI/RPC path selection, and an SDK factory with an explicit readiness barrier. Preserve spaces and blank lines in cell-aware tool previews.
