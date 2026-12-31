# @narumitw/pi-codex-imagegen

## 0.4.1

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.4.0

### Minor Changes

- [#2392](https://github.com/narumiruna/pi-extensions/pull/2392) [`7aa6a04`](https://github.com/narumiruna/pi-extensions/commit/7aa6a0443a1a16462a49353d933fa3d7b37c7451) Thanks [@narumiruna](https://github.com/narumiruna)! - Enable **Image uploads** by default, including on upgrades where `allowImageUploads` is unset. The model can upload local or recent conversation images to ChatGPT for edits without asking each time. To block edits, turn off **Image uploads** in `/codex-imagegen` → Settings. Existing `allowImageUploads: false` and Pi's `images.blockImages` still block uploads.

## 0.3.0

### Minor Changes

- [#2336](https://github.com/narumiruna/pi-extensions/pull/2336) [`6aa2877`](https://github.com/narumiruna/pi-extensions/commit/6aa2877ff55adadf995231987620d8dbe8b377b9) Thanks [@narumiruna](https://github.com/narumiruna)! - Edit images with `codex_imagegen` using up to five local files or recent conversation images. Enable **Image uploads** in `/codex-imagegen` → Settings to allow edits. Existing generation calls need no changes.

- [#2345](https://github.com/narumiruna/pi-extensions/pull/2345) [`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f) Thanks [@narumiruna](https://github.com/narumiruna)! - Add Pi TUI Kit's `runEditor()` multiline dialog. On cancellation, the dialog checks child process identities during Unix cleanup and restores input only to a live terminal, even when shutdown events overlap. Use an editor command that waits until you finish editing. On Windows, use an `.exe` instead of a batch wrapper. Voice and Imagegen prompts and Fleet tasks and messages now support external editing without submitting. Fleet warns about partial launches and keeps a completed launch when cancellation arrives during cleanup. Goal, Starship, and Statusline use the same Pi-style dialog to prevent narrow-window crashes and preserve long pastes across external edits. Goal can recover from a failed prompt after the menu closes without overwriting a newer Goal.

### Patch Changes

- [#2346](https://github.com/narumiruna/pi-extensions/pull/2346) [`4b6d41a`](https://github.com/narumiruna/pi-extensions/commit/4b6d41a843f584deac1556be0fedc0712111a04e) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove dedicated Help actions from slash command menus and submenus. Existing direct `help` subcommands and Status actions remain available.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.2.13

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.2.12

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.2.11

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.2.10

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.2.9

### Patch Changes

- aede3f3: Load image validation and file-writing code when generation starts instead of at Pi startup. Destination checks still run before the provider request.

## 0.2.8

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.2.7

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.2.6

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.2.5

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.2.4

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.2.3

### Patch Changes

- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.2.2

### Patch Changes

- e46b610: Reduce Pi startup work by loading unused BTW and Codex Imagegen UI on first use. Preserve command registration, settings, tool exposure, and session cleanup.
- Updated dependencies [4f79c28]
  - @narumitw/pi-tui-kit@0.69.1

## 0.2.1

### Patch Changes

- 54f2700: Preserve fullscreen viewport capture through custom list wrappers so default and configured paging keys reach the focused list. Keep native transcript search, unrelated overlays, free-text modes, paste, and hard cancellation unchanged. Filter Kit key hints according to each screen's capture policy.
  
  Update Recall and File Context to the current Kit dependency range. The selected consumer releases require the fixed Kit patch through Changesets dependency-floor updates.
- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 0.2.0

### Minor Changes

- 5e7658f: Enable the `codex_imagegen` model tool by default. Existing `toolEnabled: false` overrides remain disabled, and invalid or unreadable settings keep tool access disabled. Disable model access through `/codex-imagegen` Settings or the user settings file; manual generation remains available.

### Patch Changes

- 33ace2b: Remove the experimental classification from package metadata, tool and command descriptions, menus, and documentation. The request contract is confirmed against OpenAI Codex source. Keep internal-endpoint, account-access, quota, and live-verification limits unchanged.
- Updated dependencies [a21d39b]
- Updated dependencies [f68aa54]
- Updated dependencies [b062d21]
  - @narumitw/pi-tui-kit@0.68.0

## 0.1.1

### Patch Changes

- Updated dependencies [57eeae7]
  - @narumitw/pi-tui-kit@0.67.0

## 0.1.0

### Minor Changes

- 393c25e: Add experimental image generation through the Codex image endpoint with an `/codex-imagegen` menu, user settings, and an opt-in model tool. No Codex agent or plugins are started.
- afa50bc: Require an exact `path` for image generation and remove the output-directory setting. Use Pi-native path resolution, overwrite existing files, follow symlinks, and request a destination in the manual menu without adding extensions or generating filenames.
