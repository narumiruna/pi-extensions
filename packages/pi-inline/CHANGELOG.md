# @narumitw/pi-inline

## 0.14.3

### Patch Changes

- [#2467](https://github.com/narumiruna/pi-extensions/pull/2467) [`35644ad`](https://github.com/narumiruna/pi-extensions/commit/35644ad5b12347623cb4f21dfa66df3c50cb1c57) Thanks [@narumiruna](https://github.com/narumiruna)! - Fix fullscreen file actions when the pointer moves within 📄 or immediately after release. Clicking across the two cells now copies the path or opens the file menu instead of selecting the icon.

## 0.14.2

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.14.1

### Patch Changes

- [#2344](https://github.com/narumiruna/pi-extensions/pull/2344) [`ae6a7da`](https://github.com/narumiruna/pi-extensions/commit/ae6a7da0f010ae8b947646a9cb66b90b14003374) Thanks [@narumiruna](https://github.com/narumiruna)! - Keep links and badges literal in tab-indented code blocks. Preserve file destinations and trailing text when brackets span a link boundary, and keep file and image copy icons clickable after wrapping.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.14.0

### Minor Changes

- Remove the formatting hint from the system prompt and the Prompt Hint controls from `/inline`. Existing `promptHintEnabled` and `promptHintText` settings are ignored and left unchanged. Badges and file links still render in the terminal. ([#2320](https://github.com/narumiruna/pi-extensions/pull/2320) by [@narumiruna](https://github.com/narumiruna))

## 0.13.1

### Patch Changes

- Restore fullscreen selection highlighting for quotes that end in a zero-width space. A single empty table cell no longer blocks Pi's normal copy command. Copied rectangles still include empty cells. ([#2306](https://github.com/narumiruna/pi-extensions/pull/2306) by [@narumiruna](https://github.com/narumiruna))

## 0.13.0

### Minor Changes

- **Pi Files 0.x behavior change:** Clicking a file link now uses Pi's normal link handler instead of opening the Pi Files viewer. Use `/files open <path>` to read a project file inside Pi without Pi Inline. ([#2294](https://github.com/narumiruna/pi-extensions/pull/2294) by [@narumiruna](https://github.com/narumiruna))

  With both extensions updated, click 📄 next to a project file in fullscreen mode and choose **Copy path** or **Open in window**. Pi Inline still copies the original Markdown destination immediately when no viewer is available.

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.12.0

### Minor Changes

- Preview local `file:///` and `file://localhost/` URLs in Markdown links and linked badges. Hovering respects line anchors such as `#L12-L20`, and the copy button keeps the original URL. ([#2277](https://github.com/narumiruna/pi-extensions/pull/2277) by [@narumiruna](https://github.com/narumiruna))

## 0.11.1

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.11.0

### Minor Changes

- e8f8184: Drag from text in a fullscreen blockquote to copy plain text, or from a quote border to keep Markdown quote levels. Both modes remove display wrapping and preserve paragraph breaks.

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.10.1

### Patch Changes

- a3aa2ae: Fix Markdown table selection in Pi fullscreen mode. Dragging across table cells now copies only the selected rows and columns, without table borders or text from other cells.

## 0.10.0

### Minor Changes

- 8c477a4: In fullscreen mode, drag across a Markdown table to select a rectangle of cells. When you copy the selection, cells in each row are separated by tabs and rows are separated by newlines. Pi's Copy on select setting controls whether the selection is copied when you release the mouse.

## 0.9.2

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.9.1

### Patch Changes

- 7f103ae: Update Sharp to 0.35.6 in Inline and minimatch to 11.0.10 in Sync. Update cross-spawn to 8.0.0 in LSP to better preserve quoted arguments passed through Windows batch launchers.

## 0.9.0

### Minor Changes

- e1e4812: Click the leading file or image icon to copy the Markdown destination of a file link or linked badge in fullscreen. The label or badge still opens the link and supports previews. Code block copy buttons keep 📋. Text buttons and the Copy Button Style setting are removed; a saved `copyButtonStyle` value is ignored.

### Patch Changes

- ccc9f57: Use the clipboard emoji (📋) for file path and code block copy buttons in fullscreen mode. Text labels are unchanged.

## 0.8.1

### Patch Changes

- 6197738: Reduce startup time by loading the settings UI on the first `/inline` command and shipping a generated Pi runtime. Build Inline before loading its package directory from a local checkout; the source entry remains available for development.

## 0.8.0

### Minor Changes

- 2f00d6a: Add copy buttons next to styled local Markdown file links. Use icons without a background by default, with a Text option in `/inline` for both file paths and code blocks.

## 0.7.5

### Patch Changes

- 031bc90: Remove the Pi version allowlist for fullscreen code block copying. The **Copy code** button and click-to-copy now depend on fullscreen capabilities, including on Pi 1.7.0.

## 0.7.4

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.7.3

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.7.2

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.7.1

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.7.0

### Minor Changes

- 8826299: Copy whole fenced code blocks in fullscreen mode with a button on the left by default. Use `/inline` to align it on the right, switch to single-click copying, or keep Pi's native behavior.
- 95d576b: **Breaking change:** Remove the `/inline-markup` compatibility alias. Use `/inline` to open the same settings menu.

## 0.6.2

### Patch Changes

- 4736102: Use fragment-free `file://` click URLs for styled local Markdown links and linked badges with anchors and no query. Keep source-line anchors for hover previews. Opening the file depends on the terminal and does not jump to the anchor.

## 0.6.1

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.6.0

### Minor Changes

- 502e95d: Preview local text files outside the workspace by hovering over Markdown links in fullscreen mode. The `externalPreviewRoots` setting is now ignored, including empty lists that previously disabled external previews. External images, symbolic links, and `node_modules` are still excluded. Hover previews stay on screen and are not sent to the model or stored in the session.

## 0.5.0

### Minor Changes

- 41c08ba: Open the settings menu with `/inline`. `/inline-markup` remains a compatibility alias. Turn the system prompt hint on or off, or edit its text. After saving a change, choose whether to reload now or apply it in a later session. The default hint and session-only Wikilinks behavior are unchanged.

## 0.4.0

### Minor Changes

- 2722e8a: Style explicit Markdown file links outside the workspace. Allow bounded text previews in approved directories when users set `externalPreviewRoots` in their user settings. External previews remain off by default.

### Patch Changes

- 913bf63: Show a picture icon on ordinary Markdown file links to PNG, JPEG, GIF, and WebP paths. Other file icons, linked badges, and hover preview rules stay the same.

## 0.3.0

### Minor Changes

- 0501c6c: Rename the package from `@narumitw/pi-inline-markup` to `@narumitw/pi-inline`. The `/inline-markup` command and rendering behavior are unchanged. To migrate, remove the old npm source and install the new one in the same scope (`-l` for project installs). For a local checkout, use `packages/pi-inline` instead. Do not load both copies.

## 0.2.0

### Minor Changes

- 20ea0d0: Preview local PNG, JPEG, GIF, and WebP files by hovering over their Markdown links in Pi's fullscreen terminal UI. Image previews require Kitty graphics support and use the same workspace file restrictions as text previews. Previews use the original pixel dimensions and only scale down when the image does not fit in the available terminal space. There is no fixed source file size or pixel count limit. The overlay fits the image so it does not hide unrelated transcript content on the right.

### Patch Changes

- c780a73: Style and preview explicit Markdown file links to hidden workspace paths such as `.github/workflows/ci.yml`. Wikilink lookup still skips hidden paths, and previews still exclude `node_modules`, symbolic links, and files outside the workspace.

## 0.1.1

### Patch Changes

- b4d2c30: Remove the extension name and identifier from the prompt guidance. Keep a generic badge label and a Markdown file citation example. Rendering and wikilink behavior are unchanged.

## 0.1.0

Package the former project-local extension for independent installation. Wikilinks
resolve in Pi's working directory rather than the extension's installation directory.
