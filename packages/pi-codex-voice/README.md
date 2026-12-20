# 🎙️ pi-codex-voice

[![npm: not published](https://img.shields.io/badge/npm-not%20published-lightgrey)](./package.json)
[![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Dictate into Pi's interactive editor on macOS, Windows, or WSL2. Codex Voice uses your existing OpenAI Codex login and inserts the transcript at the cursor without submitting the prompt.

## ✨ Features

- Start recording with **F8** or `/voice` and check elapsed time and input level in a two-line overlay.
- Cancel before upload or transcribe the recording without replacing your draft.
- Use Pi's `openai-codex` OAuth credentials without a separate API key.

## 📦 Install

Extensions run with Pi's permissions. Review the source before loading it. Install FFmpeg on the machine that runs Pi.

- **macOS:** Install FFmpeg (for example, with `brew install ffmpeg`). Run `ffmpeg -hide_banner -devices` in the same terminal you use for Pi. Check that `avfoundation` appears as an input device. When macOS asks, allow your terminal app to use the microphone. To review access, open **System Settings → Privacy & Security → Microphone**. If the first attempt times out while you grant access, start recording again.
- **Windows or WSL2:** Install Windows FFmpeg with DirectShow support, put `ffmpeg.exe` on Pi's `PATH`, and allow desktop apps to use the microphone in Windows.

This package is not yet on npm. From the repository root, try it for one session without a build:

```sh
pi -e ./packages/pi-codex-voice
```

To keep using the local checkout:

```sh
pi install ./packages/pi-codex-voice
```

If you used the project-local prototype, load this package instead. The old `.pi/extensions/codex-voice` directory is no longer auto-loaded. If you already load all extensions from the repository root, do not install a second copy.

## 🚀 Quick start

1. In interactive Pi, use `/login` to sign in to **OpenAI Codex** if needed.
2. Press **F8** or enter `/voice`. If your Mac uses the top row for media controls, press **Fn + F8**. Choose a microphone on first use and wait for **● REC** before speaking.
3. Press **F8** or **Enter** to stop and upload the clip to ChatGPT for transcription. Review the inserted text before pressing **Enter** in the editor.

## 💬 Commands

`/voice` starts recording without arguments. Use it if your terminal intercepts **F8**. Reloading or switching sessions clears the microphone selection.

On macOS, the number next to each microphone is its current FFmpeg audio index. After you choose, Codex Voice checks the list again. If the index no longer points to a single input with the same name, it shows the updated list instead of recording. If no inputs remain, check **System Settings → Sound → Input**.

You can choose between microphones with the same name by index. Codex Voice remembers your choice only if the name is unique in both lists. Before each reuse, it checks the name and index once and asks you to choose again if either changed or became ambiguous.

Press **Esc** or **Ctrl+C** to cancel. The editor returns immediately. Wait for FFmpeg to close before starting another recording. Codex Voice ignores F8 repeats that the terminal marks as repeats.

## 🔒 Security and privacy

The extension keeps audio in memory. It sends one WAV file to `https://chatgpt.com/backend-api/transcribe` only after you stop recording with **F8** or **Enter**. It does not send the draft, write audio to disk, retry automatically, or switch providers. Cancel while recording to discard the clip without uploading it. During transcription, cancellation prevents insertion but cannot recall audio already sent.

This is an internal ChatGPT endpoint. Access is not guaranteed and requests may consume quota. For HTTP 401, sign in again. HTTP 403 can indicate an account restriction.

## 🚧 Limitations

- There is no preset recording time limit. Audio uses about 2.9 MB of memory per minute before WAV encoding. Silent clips and clips shorter than half a second are discarded.
- The WAV format allows up to 4,294,967,258 bytes of audio at these settings (about 24 hours 51 minutes). If the next chunk exceeds this limit, recording stops and the clip is discarded without uploading. Available memory or service limits can be lower.
- The meter shows the peak input level in each 120 ms interval. If recording fails, the overlay shows **Stopping…** until FFmpeg exits, then reports the error. The 30-second transcription timeout starts after recording stops.

## Verification

From the repository root with development dependencies installed:

```sh
npm run check --workspace @narumitw/pi-codex-voice
npm exec -- vitest run packages/pi-codex-voice/test
```

The tests use a simulated recorder, synthetic credentials, and mock responses. They do not capture microphone audio or use a real account.

## 🔎 Keywords

Pi, Codex, dictation, speech-to-text, FFmpeg, AVFoundation, macOS, DirectShow, WSL2

## 📄 License

[MIT](./LICENSE)
