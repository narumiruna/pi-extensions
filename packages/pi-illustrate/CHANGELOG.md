# @narumitw/pi-illustrate

## 0.2.11

### Patch Changes

- Updated dependencies ([#2292](https://github.com/narumiruna/pi-extensions/pull/2292) by [@mvanhorn](https://github.com/mvanhorn); [#2296](https://github.com/narumiruna/pi-extensions/pull/2296) by [@narumiruna](https://github.com/narumiruna))
  - @narumitw/pi-tui-kit@0.79.0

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
