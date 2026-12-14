# 🎙️ Pi STT

[![npm: not published](https://img.shields.io/badge/npm-not%20published-lightgrey)](../../README.md#-releases) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Speak into your microphone to insert text at the cursor in the Pi Coding Agent editor. Review the draft before sending it.

## ✨ Features

- Add speech to an existing draft without replacing the rest of the text.
- Transcribe locally with automatic language detection and a prompt that favors Traditional Chinese for Chinese speech.
- Cancel while recording or transcribing without changing the draft.

## 📦 Install

Pi extensions run with your user permissions. Only use trusted packages, executables, and models. Pi STT is not yet published to npm.

Install FFmpeg and [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on the machine running Pi. Both `ffmpeg` and `whisper-cli` must be on `PATH`.

- Ubuntu 26.04 (including WSLg): `sudo apt install ffmpeg whisper.cpp`. Use the default PulseAudio input. On WSLg, allow desktop apps to access the microphone in Windows privacy settings.
- macOS: `brew install ffmpeg whisper-cpp`. Allow microphone access for the terminal when prompted.

Download a multilingual model once. This example uses the quantized small model (about 190 MB). If you use a custom Pi agent directory, replace `~/.pi/agent` with that directory.

```sh
curl -fL --create-dirs -o ~/.pi/agent/pi-stt/model.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin
```

From the repository root, try the extension for one session:

```sh
pi -e ./packages/pi-stt
```

To keep loading it from this checkout, run `pi install ./packages/pi-stt` and restart Pi. No package build is required.

## 🚀 Quick start

1. Place the cursor in the Pi editor. Press **Alt+M** and speak when **Recording** appears.
2. Press **Alt+M** again or **Enter** to stop. Recording stops automatically after two minutes.
3. Wait for the text to appear. Edit it as needed, then press **Enter** to send.

Press **Esc** to discard the recording or cancel transcription. Enter and Esc refer to Pi's default confirm and cancel keys.

## 💬 Commands

`/stt` starts dictation from an empty editor if your terminal does not forward Alt+M. It takes no arguments. Dictation requires Pi's interactive terminal UI; it is unavailable in print, JSON, and RPC modes.

## 🔒 Security and privacy

Pi STT records only when you start dictation. It passes audio from FFmpeg to `whisper-cli` in memory. It does not save recordings, upload audio, require an API key, or register a model-callable tool. Sending the draft shares its text with your configured Pi provider as usual.

## 🚧 Limitations

Use the default microphone on Linux with PulseAudio or a compatible server, WSLg, or macOS with AVFoundation. A remote Pi process does not automatically have access to your local microphone. Short clips, silence, and background noise can produce incorrect text. Check the transcript, especially if it begins with `!` or `/`, before submitting it.

## 🔎 Keywords

Pi extension, dictation, speech-to-text, Whisper, voice input.

## 📄 License

MIT. See [LICENSE](./LICENSE).
