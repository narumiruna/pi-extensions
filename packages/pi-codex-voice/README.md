# 🎙️ pi-codex-voice

[![npm](https://img.shields.io/npm/v/@narumitw/pi-codex-voice)](https://www.npmjs.com/package/@narumitw/pi-codex-voice)
[![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Dictate into Pi's interactive editor on macOS, Windows, or WSL2.

## ✨ Features

- Insert text at the cursor without submitting your draft.
- Use your OpenAI Codex login without a separate API key.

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

If your terminal intercepts **F8**, run `/codex-voice` without arguments to start recording.

## 🔒 Security and privacy

Codex Voice keeps audio in memory. Transcription sends the clip, not your draft, to an internal ChatGPT endpoint. Access is not guaranteed and requests may consume quota.

Press **Esc** or **Ctrl+C** while recording to discard the clip without uploading it. During transcription, cancellation prevents insertion but cannot recall audio already sent.

## 🚧 Limitations

Long recordings can exceed available memory or service limits. If a recording exceeds the WAV size limit, Codex Voice discards the entire clip without uploading it.

## Verification

From the repository root with development dependencies installed:

```sh
npm run check --workspace @narumitw/pi-codex-voice
npm exec -- vitest run packages/pi-codex-voice/test
```

## 🔎 Keywords

Pi, Codex, dictation, speech-to-text, FFmpeg, AVFoundation, macOS, DirectShow, WSL2

## 📄 License

[MIT](./LICENSE)
