# Codex Voice

This project-local Pi extension records audio on Windows or WSL2 and inserts the ChatGPT transcript at the cursor. It does not submit the prompt.

## Quick start

1. Make sure Windows `ffmpeg.exe` is on Pi's PATH and has DirectShow support. Allow desktop apps to use the microphone in Windows.
2. In a trusted checkout, start Pi in the interactive terminal. Use `/login` for **OpenAI Codex** if needed. Run `/reload` if Pi was already open.
3. Press **F8** in the editor or enter `/voice`. Choose a microphone on first use. Wait for **● REC**, then speak. The two-line overlay shows the input level and elapsed time.
4. Press **F8** or **Enter** to transcribe. Recording stops and the extension uploads the clip to ChatGPT. Review the inserted text before pressing Enter in the editor.

Press **Esc** or **Ctrl+C** while recording to discard the clip without uploading it. The editor returns immediately. Wait for FFmpeg to close before starting another recording. The extension ignores F8 repeats that the terminal marks as repeats. During transcription, cancellation prevents insertion but cannot recall audio already sent. Reloading or switching sessions clears the microphone choice.

## Limits and privacy

- There is no preset recording time limit. Audio stays in memory until you stop or cancel (about 2.9 MB per minute before WAV encoding). The extension discards silent clips and clips shorter than half a second.
- The WAV format allows up to 4,294,967,258 bytes of audio at these settings (about 24 hours 51 minutes). If the next chunk exceeds this limit, recording stops and the clip is discarded without uploading. Available memory or service limits can be lower.
- The meter shows the peak across all audio received in each 120 ms interval. If recording fails, the overlay shows **Stopping…** until FFmpeg exits, then reports the error. The 30-second transcription timeout starts after recording stops.
- It sends one WAV file to `https://chatgpt.com/backend-api/transcribe` with Pi's `openai-codex` OAuth login. It does not send the draft, save an audio file, retry automatically, or fall back to another provider.
- This is an internal ChatGPT endpoint. Access is not guaranteed and requests may consume quota. HTTP 401 suggests signing in again; 403 may indicate an account restriction. See the [feasibility assessment](../../../docs/feasibility/pi-code-voice.md).

## Verification

From the repository root, with dependencies installed:

```sh
npm exec -- tsc -p .pi/extensions/codex-voice/tsconfig.json
PI_EXTENSIONS_TEST_DIRECTORY=.pi/extensions/codex-voice npm exec -- vitest run
```

These tests use a simulated recorder, synthetic credentials, and mock responses. They do not capture audio or use a real account.
