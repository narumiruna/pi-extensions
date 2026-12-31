# @narumitw/pi-illustrate

## 0.2.14

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.2.13

### Patch Changes

- [#2382](https://github.com/narumiruna/pi-extensions/pull/2382) [`d75c3f9`](https://github.com/narumiruna/pi-extensions/commit/d75c3f952e807ae90bf85b8cabb7403b25560881) Thanks [@narumiruna](https://github.com/narumiruna)! - Use Pi's text extraction helper in Codex Compact, Codex Voice, Illustrate, and Starship without changing separators. Files uses Pi's page navigation when available and keeps the same keybindings and page size on older hosts. Subagents uses Pi's RPC types and model output limits.
- Updated dependencies [[`f830362`](https://github.com/narumiruna/pi-extensions/commit/f830362deb079215b7b76ec9835ff57c738f9119), [`cabdf09`](https://github.com/narumiruna/pi-extensions/commit/cabdf098c0ed3ac21f61016a2e56575bc8dbf295)]:
  - @narumitw/pi-tui-kit@0.80.1

## 0.2.12

### Patch Changes

- [#2346](https://github.com/narumiruna/pi-extensions/pull/2346) [`4b6d41a`](https://github.com/narumiruna/pi-extensions/commit/4b6d41a843f584deac1556be0fedc0712111a04e) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove dedicated Help actions from slash command menus and submenus. Existing direct `help` subcommands and Status actions remain available.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.2.11

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.2.10

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.2.9

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.2.8

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.2.7

### Patch Changes

- 6197738: Reduce startup work by loading only Kit's terminal sanitizer instead of the full Kit library. Diagram rendering and terminal output are unchanged.

## 0.2.6

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.2.5

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.2.4

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.2.3

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.2.2

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.2.1

### Patch Changes

- 253ea89: Keep the settings save indicator from changing Pi's render rows when frames are reused.

## 0.2.0

### Minor Changes

- 4f50aea: Add local SVG and Mermaid terminal previews, appearance-aware resizing, opt-in model images, and the `/illustrate` settings menu. Retry preview updates when the local render queue is full, preserve completed results at the preview cache limit, and account for rounded raster dimensions when capping resolution.

### Patch Changes

- 07f7e31: Avoid TUI redraws while a preview waits for render capacity. Keep redraws after a completed render or a permanent render error.
- 08ad672: Reuse unchanged preview output so Pi can move and scroll fullscreen images without uploading the same PNG again. Include encoded image output in the session cache limit.

## 0.1.0

Initial local SVG and Mermaid terminal previews.
