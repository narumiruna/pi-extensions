# @narumitw/pi-agentfs

## 0.2.21

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.2.20

### Patch Changes

- [#2387](https://github.com/narumiruna/pi-extensions/pull/2387) [`25e5de1`](https://github.com/narumiruna/pi-extensions/commit/25e5de1da7e7b555f9244acfbbacb7db4f7d8276) Thanks [@narumiruna](https://github.com/narumiruna)! - Update Pi AgentFS to `just-bash` 3.6.5, Pi Inspect to Radix Collapsible 1.2.6, Pi OTel to OpenTelemetry SDK 3.2 and OTLP 0.303, Pi Sync to `minimatch` ^11.0.20, and Pi Ticker to `@earendil-works/chord` 1.11.0.

- [#2380](https://github.com/narumiruna/pi-extensions/pull/2380) [`3a4cda3`](https://github.com/narumiruna/pi-extensions/commit/3a4cda35aecf3de29a84d04d52b9c1757e89af50) Thanks [@narumiruna](https://github.com/narumiruna)! - Reuse Pi's output limits in AgentFS and its text extraction helper in AgentFS, Chrome DevTools, Starship, and Sync. Keep the existing text separators and truncation notices. Share cancellation handling between Chat's room and directory network operations.
- Updated dependencies [[`f830362`](https://github.com/narumiruna/pi-extensions/commit/f830362deb079215b7b76ec9835ff57c738f9119), [`cabdf09`](https://github.com/narumiruna/pi-extensions/commit/cabdf098c0ed3ac21f61016a2e56575bc8dbf295)]:
  - @narumitw/pi-tui-kit@0.80.1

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
