# @narumitw/pi-codex-voice

## 0.1.0

### Minor Changes

- [#2326](https://github.com/narumiruna/pi-extensions/pull/2326) [`f0ff1be`](https://github.com/narumiruna/pi-extensions/commit/f0ff1be8965e1374d27af6512c9734a0630a2aee) Thanks [@narumiruna](https://github.com/narumiruna)! - Add voice dictation for the Pi editor on Windows and WSL2. Start with F8 or `/voice`, then transcribe with your existing OpenAI Codex login or cancel before upload. The transcript appears at the cursor without submitting the draft.

- [#2327](https://github.com/narumiruna/pi-extensions/pull/2327) [`d99712c`](https://github.com/narumiruna/pi-extensions/commit/d99712c8f5f1d1869d6208e3b0a47b35f6acbcf9) Thanks [@narumiruna](https://github.com/narumiruna)! - Add macOS dictation with FFmpeg's AVFoundation input. Start with F8 or `/voice`. If the selected microphone changes or its name is ambiguous, choose the input again before recording.

### Patch Changes

- [#2329](https://github.com/narumiruna/pi-extensions/pull/2329) [`45798b4`](https://github.com/narumiruna/pi-extensions/commit/45798b409ed202f858c17f95bc58bcf3c6b1ee6d) Thanks [@narumiruna](https://github.com/narumiruna)! - On macOS, Codex Voice now checks the selected microphone again before recording. If its name or audio index changes while the menu is open, Codex Voice asks you to choose again.
