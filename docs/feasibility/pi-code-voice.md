# Voice input for Pi (`pi-code-voice`)

## Conclusion

**Pi supports dictation without a core change.** A user confirmed that the [project-local Codex Voice extension](../../.pi/extensions/codex-voice/README.md) transcribed microphone input with an existing Codex login. This confirms access for one account, not availability for other accounts, quota rules, or long-clip support.

## Scope and criteria

Codex Voice lets a user dictate part of a prompt in Pi's interactive terminal, review it, and press Enter to send it. It does not start a two-way voice conversation.

The initial target is WSL2 with Windows FFmpeg and Pi's default editor. Success means that the user can:

- Start and stop recording explicitly, see when the microphone is active, and cancel before upload.
- Transcribe a sentence containing Chinese and an English code identifier with the existing `openai-codex` login, without a separate API key.
- Insert the result at the current cursor without replacing surrounding text or submitting the prompt. A cancelled or failed request must leave the draft unchanged.

## Technical approach

Register `F8` with `pi.registerShortcut()` to toggle recording. Provide `/voice` if the terminal intercepts the shortcut. A toggle avoids relying on key-release events. [The former Codex composer](https://github.com/openai/codex/blob/4e119a3b38e4a4decfccb003acecabc4614142b6/codex-rs/tui/src/bottom_pane/chat_composer.rs#L119-L125) had to infer when the user released the spacebar on some terminals.

Start `ffmpeg.exe` only on request. Show recording and transcription states in a two-line `ctx.ui.custom()` overlay. Like the [former Codex recorder](https://github.com/openai/codex/blob/4e119a3b38e4a4decfccb003acecabc4614142b6/codex-rs/tui/src/voice.rs#L285-L316), accumulate samples in memory without a preset recording duration. Wrap the audio as a WAV file after recording stops. Send only that clip, not the editor contents. Use `ctx.ui.pasteToEditor()` for the returned text.

While recording, Esc should stop the process and discard the clip. After upload starts, cancellation can suppress the result but cannot recall bytes already sent. On `session_shutdown`, stop recording, abort pending work, and discard late results. Never paste into a replacement session's draft. See [session-owned UI](../adr/0040-session-owned-ui.md).

## Assessment and evidence

### Editor and audio capture

| Check | Observed result | What remains unverified |
| --- | --- | --- |
| Pi 1.10.0 editor | In a headless check, `pasteToEditor()` inserted `修正 parseConfig 的錯誤` between `請幫我` and `，謝謝。` with zero submit events. | Recognition accuracy and behavior in third-party editors. The inserted text was supplied directly. |
| Shortcut | Pi's `matchesKey()` recognized a simulated F8 sequence. | Whether F8 reaches the extension in the target terminal without a shortcut conflict. |
| Device discovery | Windows FFmpeg 8.0.1 listed one DirectShow microphone input from WSL2. | Microphone permission, signal quality, and release of the device after cancellation. |
| Audio transport | Windows FFmpeg generated 125 seconds of 24 kHz mono PCM16 audio. In regular and fullscreen Pi sessions, the extension could cancel or pass the entire clip to a mock transcription endpoint. | Server limits for long recordings. |

These automated checks did not capture microphone audio or contact the service. The [Pi extension API](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md) provides the editor, input, overlay, and shutdown hooks.

### Transcription and account access

Codex [removed its unfinished composer dictation flow](https://github.com/openai/codex/commit/3bbc1ce00395b6b31ed5940814a2dc4cf633228f). Its current [`/voice` command](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/tui/voice.md) controls a voice call. The relevant reference for Pi is the separate [single-clip transcription client](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/backend-client/src/client.rs#L514-L548).

With the [default ChatGPT backend](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/model-provider/src/chatgpt_base_url.rs#L6), the client posts a multipart `file` to `https://chatgpt.com/backend-api/transcribe` and reads the JSON `text` field. The [Codex app server](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/app-server/src/extensions/audio_transcripts.rs#L44-L96) uses this client for Guardian approval checks with ChatGPT credentials. The [request test](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/backend-client/src/client_request_tests.rs#L24-L46) verifies the request format against a mock server, not live access.

This repository's [image client](../../packages/pi-codex-imagegen/src/image-client.ts#L181-L211) shows how to resolve Pi-managed OAuth with `getProviderAuth("openai-codex")`, check the destination, and reject redirects. Access to the image endpoint does not establish permission to use the internal transcription endpoint, its stability, or whether a subscription covers the request.

## Recommendation and next steps

1. **Check recognition quality.** With permission to upload audio and potentially consume quota, test a known sentence such as `請修正 parseConfig 的錯誤`. Check the Chinese wording and identifier separately. Do not log credentials, audio, or response bodies.
2. **Check each target terminal.** Verify that the microphone stops, the surrounding text remains intact, and Pi does not submit the prompt until Enter. Separately test cancellation before upload and a session switch during transcription. Neither may insert text.
3. **If access is denied, reassess the login requirement.** Do not retry automatically or send the clip elsewhere. The [former Codex client](https://github.com/openai/codex/blob/4e119a3b38e4a4decfccb003acecabc4614142b6/codex-rs/tui/src/voice.rs#L797-L833) also supported the OpenAI Audio API with a separate API key. Local transcription would avoid uploading audio but require a local model. Neither alternative was tested here.
