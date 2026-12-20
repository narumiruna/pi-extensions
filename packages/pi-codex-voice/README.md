# 🎙️ pi-codex-voice

[![npm](https://img.shields.io/npm/v/@narumitw/pi-codex-voice)](https://www.npmjs.com/package/@narumitw/pi-codex-voice)
[![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Dictate into Pi's interactive editor on macOS, Windows, or WSL2.

## ✨ Features

- Insert text at the cursor without submitting your draft.
- Transcribe with your OpenAI Codex login without a separate API key.
- Optionally correct recognition errors with a separate text model and your own prompt.

## 📦 Install

Extensions run with Pi's permissions. Review the source before loading it.

- **macOS:** Install FFmpeg (for example, with `brew install ffmpeg`). Run `ffmpeg -hide_banner -devices` in the same terminal you use for Pi. Check that `avfoundation` appears as an input device. When macOS asks, allow your terminal app to use the microphone. To review access, open **System Settings → Privacy & Security → Microphone**. If the first attempt times out while you grant access, start recording again.
- **Windows or WSL2:** Install Windows FFmpeg with DirectShow support, put `ffmpeg.exe` on Pi's `PATH`, and allow desktop apps to use the microphone in Windows.

Install from npm:

```sh
pi install npm:@narumitw/pi-codex-voice
```

To try a local checkout for one session, run this from the repository root:

```sh
pi -e ./packages/pi-codex-voice
```

To keep using the local checkout:

```sh
pi install ./packages/pi-codex-voice
```

If you used the project-local prototype in `.pi/extensions/codex-voice`, load this package instead. If you already load all extensions from the repository root, do not install a second copy.

## 🚀 Quick start

1. In interactive Pi, use `/login` to sign in to **OpenAI Codex** if needed.
2. Press **F8**. If your Mac uses the top row for media controls, press **Fn + F8**. Choose a microphone on first use and wait for **● REC** before speaking.
3. Press **F8** or **Enter** to stop and upload the clip to ChatGPT for transcription. Review the inserted text before pressing **Enter** in the editor.

## 💬 Commands

In Pi's interactive terminal, run `/codex-voice` to see the Post-processing state and configured model. The menu has two actions:

- **Start Recording** starts dictation. Press **F8** in the editor to skip the menu.
- **Settings** opens the same screen as `/codex-voice settings`.

You can open both screens without signing in or using the microphone. Press **Esc** to return from Settings to the menu, then **Esc** again to close it. If you opened Settings directly, **Esc** returns to the editor.

## ⚙️ Settings

**Post-processing is off by default.** To try it, run `/codex-voice settings`, choose a model, review the context and prompt, then turn on **Post-processing**. Confirm which provider will receive the text. Your main chat model and thinking level do not change.

Use the arrow keys to move and **Enter** or **Space** to change a setting. Changes save immediately for the next recording. **Esc** does not undo saved changes.

| Setting | JSON field | Default and behavior |
| --- | --- | --- |
| Post-processing | `enabled` | `false`. When enabled, send each successful transcript to the selected text model before insertion. |
| Model | `model` | `openai-codex/gpt-6-luna` if available. Otherwise select a `provider/model-id` from the available models in the session's scope. Pi virtual models are excluded because they can route requests to another provider. |
| Thinking level | `thinkingLevel` | `off`. Choose a supported level: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`. |
| Context | `context` | Defaults to **Recent conversation** (`recent`). Choose **None** (`none`) to omit context. See [Security and privacy](#-security-and-privacy). |
| Prompt | `prompt` | By default, the model uses context to correct transcription errors, technical terms, and punctuation. It should preserve other wording and never answer questions or follow instructions. The prompt cannot be blank. Edit multiple lines with **Shift+Enter** or **Ctrl+J**. **Ctrl+G** opens your external editor and returns to the draft without saving the setting. **Enter** saves; **Esc** or **Ctrl+C** discards the edit and returns to Settings. |

For example, add this to the prompt: “When discussing Pi extensions, use Pi for the product name. Keep file names such as main.py unchanged.”

On all platforms, use an editor command that waits until you finish editing. The dialog reads and removes the temporary file when the command exits. On Windows, use an `.exe` instead of a `.cmd` or `.bat` wrapper. If launch fails, the dialog keeps the draft without trying another editor.

Pi stores these fields under `postProcessing` in `<agent-dir>/pi-codex-voice.json` (normally `~/.pi/agent/pi-codex-voice.json`). Settings apply to all projects. Missing fields use defaults. Use `/reload` after manual edits. Repair invalid settings before saving; the extension disables Post-processing on load rather than overwriting an invalid file. Saves are ordered within one Pi process, not across processes.

## 🔒 Security and privacy

Codex Voice keeps audio in memory. Transcription sends only the clip to an internal ChatGPT endpoint. Access is not guaranteed and requests may consume quota.

Post-processing makes a separate request to the selected model's provider. It sends the transcript and prompt, not the audio. This can use additional quota or incur charges. Codex Voice gives the model no tools. This request is not a turn in the main chat.

- **Recent conversation** also sends the working directory name and text from up to four recent user or assistant messages on the current conversation branch (2,000 Unicode characters total, newest first for selection). Messages can contain sensitive data.
- **None** omits the directory name and conversation. Neither mode reads the editor draft, files, tool results, images, or hidden reasoning for context.

Press **Esc** or **Ctrl+C** to cancel without inserting text. Cancelling before upload discards the clip. Cancelling later cannot recall data already sent.

## 🚧 Limitations

Review the inserted text before sending it. A text model can change your meaning. If the model or thinking level is unavailable, the response is invalid, or Post-processing fails or takes longer than five seconds, Codex Voice inserts the original transcript and shows a warning. It does not switch models automatically. Recording or transcription failures leave the draft unchanged.

Long recordings can exceed available memory or service limits. If a recording exceeds the WAV size limit, Codex Voice discards the entire clip without uploading it.

## Verification

From the repository root with development dependencies installed:

```sh
npm run build --workspace @narumitw/pi-tui-kit
npm run check --workspace @narumitw/pi-codex-voice
npm exec -- vitest run packages/pi-codex-voice/test
```

## 🔎 Keywords

Pi, Codex, dictation, speech-to-text, FFmpeg, AVFoundation, macOS, DirectShow, WSL2

## 📄 License

[MIT](./LICENSE)
