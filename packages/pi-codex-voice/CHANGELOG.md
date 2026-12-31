# @narumitw/pi-codex-voice

## 0.2.2

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.2.1

### Patch Changes

- [#2382](https://github.com/narumiruna/pi-extensions/pull/2382) [`d75c3f9`](https://github.com/narumiruna/pi-extensions/commit/d75c3f952e807ae90bf85b8cabb7403b25560881) Thanks [@narumiruna](https://github.com/narumiruna)! - Use Pi's text extraction helper in Codex Compact, Codex Voice, Illustrate, and Starship without changing separators. Files uses Pi's page navigation when available and keeps the same keybindings and page size on older hosts. Subagents uses Pi's RPC types and model output limits.
- Updated dependencies [[`f830362`](https://github.com/narumiruna/pi-extensions/commit/f830362deb079215b7b76ec9835ff57c738f9119), [`cabdf09`](https://github.com/narumiruna/pi-extensions/commit/cabdf098c0ed3ac21f61016a2e56575bc8dbf295)]:
  - @narumitw/pi-tui-kit@0.80.1

## 0.2.0

### Minor Changes

- [#2343](https://github.com/narumiruna/pi-extensions/pull/2343) [`7218659`](https://github.com/narumiruna/pi-extensions/commit/72186595eaa4a9c463a6365b6abeed285e868404) Thanks [@narumiruna](https://github.com/narumiruna)! - `/codex-voice` now opens a menu instead of starting dictation. Choose **Start Recording** or press **F8** in the editor to record directly.
  
  Add optional transcript correction before insertion. Choose **Settings** or run `/codex-voice settings` to select a model, thinking level, context, and prompt. Post-processing is off by default.

- [#2345](https://github.com/narumiruna/pi-extensions/pull/2345) [`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f) Thanks [@narumiruna](https://github.com/narumiruna)! - Add Pi TUI Kit's `runEditor()` multiline dialog. On cancellation, the dialog checks child process identities during Unix cleanup and restores input only to a live terminal, even when shutdown events overlap. Use an editor command that waits until you finish editing. On Windows, use an `.exe` instead of a batch wrapper. Voice and Imagegen prompts and Fleet tasks and messages now support external editing without submitting. Fleet warns about partial launches and keeps a completed launch when cancellation arrives during cleanup. Goal, Starship, and Statusline use the same Pi-style dialog to prevent narrow-window crashes and preserve long pastes across external edits. Goal can recover from a failed prompt after the menu closes without overwriting a newer Goal.

- [#2332](https://github.com/narumiruna/pi-extensions/pull/2332) [`77e5d67`](https://github.com/narumiruna/pi-extensions/commit/77e5d67ac418e04457ec1b220ce872e004e7b71b) Thanks [@narumiruna](https://github.com/narumiruna)! - Rename the dictation command from `/voice` to `/codex-voice`. The F8 shortcut is unchanged.

### Patch Changes

- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.1.0

### Minor Changes

- [#2326](https://github.com/narumiruna/pi-extensions/pull/2326) [`f0ff1be`](https://github.com/narumiruna/pi-extensions/commit/f0ff1be8965e1374d27af6512c9734a0630a2aee) Thanks [@narumiruna](https://github.com/narumiruna)! - Add voice dictation for the Pi editor on Windows and WSL2. Start with F8 or `/voice`, then transcribe with your existing OpenAI Codex login or cancel before upload. The transcript appears at the cursor without submitting the draft.

- [#2327](https://github.com/narumiruna/pi-extensions/pull/2327) [`d99712c`](https://github.com/narumiruna/pi-extensions/commit/d99712c8f5f1d1869d6208e3b0a47b35f6acbcf9) Thanks [@narumiruna](https://github.com/narumiruna)! - Add macOS dictation with FFmpeg's AVFoundation input. Start with F8 or `/voice`. If the selected microphone changes or its name is ambiguous, choose the input again before recording.

### Patch Changes

- [#2329](https://github.com/narumiruna/pi-extensions/pull/2329) [`45798b4`](https://github.com/narumiruna/pi-extensions/commit/45798b409ed202f858c17f95bc58bcf3c6b1ee6d) Thanks [@narumiruna](https://github.com/narumiruna)! - On macOS, Codex Voice now checks the selected microphone again before recording. If its name or audio index changes while the menu is open, Codex Voice asks you to choose again.
