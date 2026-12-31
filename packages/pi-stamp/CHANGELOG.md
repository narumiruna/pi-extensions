# @narumitw/pi-stamp

## 0.54.13

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.54.12

### Patch Changes

- [#2346](https://github.com/narumiruna/pi-extensions/pull/2346) [`4b6d41a`](https://github.com/narumiruna/pi-extensions/commit/4b6d41a843f584deac1556be0fedc0712111a04e) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove dedicated Help actions from slash command menus and submenus. Existing direct `help` subcommands and Status actions remain available.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.54.11

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.54.10

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.54.9

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.54.8

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.54.7

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.54.6

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.54.5

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.54.4

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.54.3

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.54.2

### Patch Changes

- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.54.1

### Patch Changes

- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 0.54.0

### Minor Changes

- ced6be5: Add a main-menu Presets action with Compact, Model, Usage, Cost, Abnormal, Detailed, and None starting points for assistant metadata and independent Settings controls for layout, model provenance, token fields, call cost, stop reasons, and opt-in debug data. Preserve legacy metadata settings on read and translate them on the next explicit save without changing unrelated settings. Require the TUI Kit fixes for bounded menus and readable settings values at narrow widths. Keep action-screen summaries concise, describe every main-menu action, and mark the current preset. Apply preset changes immediately to the original right-aligned transcript Stamp rows as the TUI cursor moves, without a separate preview block. When a Stamp has no saved metadata, recover ordinary display fields from its matching earlier assistant response on the active branch; preserve saved metadata and retain the result after confirmation. Never recover response content, IDs, diagnostics, or raw/current Thinking. Keep recording settings, saved entries, transcript expansion, and unrelated preferences unchanged. Save only after confirmation and retain an ordinary RPC selector without cursor previews.

## 0.53.0

### Minor Changes

- ec0db07: Add an opt-in output throughput setting that shows reported output tokens per creation-to-completion second on the existing stamp line, independently of response timing and assistant metadata. Preserve raw accounting inputs for later display and support compatible historical stamps.

## 0.52.0

### Minor Changes

- c045d50: Add opt-in elapsed time since the latest user message. Each non-tool-use assistant response records a fixed duration at completion, including tools and pauses, that remains unchanged across reload, resume, and tree navigation.

## 0.51.2

### Patch Changes

- 67a3049: Adapt provider, transcript, usage, deferred-tool, and telemetry behavior to Pi's current runtime contracts, including accurate cache-warming accounting and exclusion from ordinary generation traces.

## 0.51.1

### Patch Changes

- bae6fea: Reuse bounded date-time formatters and memoized stamp rendering to prevent transcript redraws from causing severe native memory growth.

## 0.51.0

### Minor Changes

- c798497: Add an optional since-user cost total to final assistant stamps.

## 0.50.1

### Patch Changes

- 5372f87: Use the dependency-free Kit terminal-text sanitizer for display labels while retaining the existing persisted metadata normalization and lazy menu boundary.
- Updated dependencies [317f7bd]
  - @narumitw/pi-tui-kit@0.61.0

## 0.50.0

### Minor Changes

- 7a7521a: Add independent Settings controls for exact timelines, Thinking level provenance, and compact abnormal outcomes.
- 182d7c9: Add expansion-only exact timelines, effective Pi Thinking level provenance, and compact abnormal outcome labels.

### Patch Changes

- 430efc5: Load generated lazy chunks through Pi's Jiti runtime so `/stamp` resolves host-provided Pi peers.

## 0.49.6

### Patch Changes

- Updated dependencies [40182e5]
  - @narumitw/pi-tui-kit@0.59.0

## 0.49.5

### Patch Changes

- 3346683: Publish generated lazy chunks at the JavaScript paths referenced by each extension runtime so deferred menus and implementations load correctly through Pi's Jiti loader.
- Updated dependencies [b9eba3a]
  - @narumitw/pi-tui-kit@0.58.0

## 0.49.4

### Patch Changes

- dc4f90e: Load each extension from a generated source-mapped Jiti runtime while preserving first-use feature boundaries.
