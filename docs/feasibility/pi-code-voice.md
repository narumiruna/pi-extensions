# Voice input for Pi (`pi-codex-voice`)

## Conclusion

**Pi supports dictation without a core change.** A user confirmed that the [Codex Voice extension](../../packages/pi-codex-voice/README.md) transcribed microphone input with an existing Codex login. This confirms access for one account, not availability for other accounts, quota rules, or long-clip support.

## Scope and criteria

Codex Voice lets a user dictate part of a prompt in Pi's interactive terminal, review it, and press Enter to send it. It does not start a two-way voice conversation.

The initial target was WSL2 with Windows FFmpeg and Pi's default editor. The extension now also targets native Windows and macOS. Success means that the user can:

- Start and stop recording explicitly, see when the microphone is active, and cancel before upload.
- Transcribe a sentence containing Chinese and an English code identifier with the existing `openai-codex` login, without a separate API key.
- Insert the result at the current cursor without replacing surrounding text or submitting the prompt. Cancellation and failed recording or transcription must leave the draft unchanged.
- Optionally correct the transcript before insertion. If only Post-processing fails, keep the original transcript.

## Technical approach

Register `F8` with `pi.registerShortcut()` to toggle recording. If the terminal intercepts the shortcut, run `/codex-voice` and select **Start Recording**. The menu also provides **Settings** without starting the microphone. A toggle avoids relying on key-release events. [The former Codex composer](https://github.com/openai/codex/blob/4e119a3b38e4a4decfccb003acecabc4614142b6/codex-rs/tui/src/bottom_pane/chat_composer.rs#L119-L125) had to infer when the user released the spacebar on some terminals.

Start FFmpeg only on request. Windows and WSL2 use `ffmpeg.exe` with DirectShow. macOS uses `ffmpeg` with AVFoundation. The video and audio lists have separate indexes, so parse only the audio section and request audio alone with `-i :<index>`. On macOS, check the input at two points:

- **After each manual choice:** List inputs again. Start recording only if exactly one entry has the selected index and its name still matches. Otherwise, show the updated list and ask again. If discovery fails or finds no inputs, stop without recording.
- **Before reuse:** Remember a choice only if its name was unique both when the menu opened and when the user confirmed it. Check the current list once before reuse. If the name or index changed or is ambiguous, ask the user to choose.

An index is not a permanent device ID. FFmpeg lists and opens inputs in separate processes. The check cannot detect a change after the last listing or a replacement with the same name and index.

Show recording and transcription states in a two-line `ctx.ui.custom()` overlay. Like the [former Codex recorder](https://github.com/openai/codex/blob/4e119a3b38e4a4decfccb003acecabc4614142b6/codex-rs/tui/src/voice.rs#L285-L316), accumulate samples in memory without a preset recording duration. Wrap the audio as a WAV file after recording stops. Send only that clip, not the editor contents, to the transcription endpoint.

After transcription, the optional Post-processing stage uses a separate request via `ctx.modelRegistry.streamSimple()`. The [settings and disclosure](../../packages/pi-codex-voice/README.md) control the model, prompt, thinking level, and conversation context. The text processor has no dependency on recording or the editor. The dictation flow ends the 30-second transcription deadline before starting the five-second Post-processing deadline. If that second stage fails, return the original transcript with a warning. Only the active operation may call `ctx.ui.pasteToEditor()`, once.

While recording, Esc should stop the process and discard the clip. After upload starts, cancellation can suppress the result but cannot recall bytes already sent. On `session_shutdown`, stop recording, abort pending work, and discard late results. Never paste into a replacement session's draft. See [session-owned UI](../adr/0040-session-owned-ui.md).

## Assessment and evidence

### Editor and audio capture

| Check | Observed result | What remains unverified |
| --- | --- | --- |
| Pi 1.10.0 editor | In a headless check, `pasteToEditor()` inserted Chinese text containing `parseConfig` at the cursor, preserved the surrounding text, and triggered no submit events. | Recognition accuracy and behavior in third-party editors. The inserted text was supplied directly. |
| Shortcut | Pi's `matchesKey()` recognized a simulated F8 sequence. | Whether F8 reaches the extension in the target terminal without a shortcut conflict. |
| macOS device discovery | On macOS 26.6.2 (arm64), the extension matched the two audio inputs listed by FFmpeg 9.0.2. FFmpeg wrote the list to stderr and exited with status 251. | Microphone permission and recording from a physical device. |
| macOS input selection | In a simulated device change from `[0] A` to `[0] B`, confirming A opened no recorder. Cancelling the new menu still opened none. Confirming B after a stable recheck opened one. | Physical device changes, microphone permission, and the macOS microphone indicator. |
| macOS audio transport | With FFmpeg's synthetic sine input in place of AVFoundation, the recorder reported a level, stopped cleanly, produced a 24 kHz WAV, and discarded a cancelled clip. | Live AVFoundation capture, device release, and transcription with a real account on macOS. |
| Device discovery | Windows FFmpeg 8.0.1 listed one DirectShow microphone input from WSL2. | Microphone permission, signal quality, and release of the device after cancellation. |
| Audio transport | Windows FFmpeg generated 125 seconds of 24 kHz mono PCM16 audio. In regular and fullscreen Pi sessions, the extension could cancel or pass the entire clip to a mock transcription endpoint. | Server limits for long recordings. |
| Post-processing | With simulated transcription and a text model, the extension inserted one corrected result or the original on timeout. Cancelling during generation suppressed late results. In an isolated Pi 1.10.0 terminal, a multiline prompt survived `/reload` and Esc discarded an unsaved edit. | Real model availability, accuracy, extra latency, and quota usage. |

These automated checks did not capture microphone audio or contact the service. The [Pi extension API](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md) provides the editor, input, overlay, and shutdown hooks.

### Transcription and account access

Codex [removed its unfinished composer dictation flow](https://github.com/openai/codex/commit/3bbc1ce00395b6b31ed5940814a2dc4cf633228f). Its current [`/voice` command](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/tui/voice.md) controls a voice call. The relevant reference for Pi is the separate [single-clip transcription client](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/backend-client/src/client.rs#L514-L548).

With the [default ChatGPT backend](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/model-provider/src/chatgpt_base_url.rs#L6), the client posts a multipart `file` to `https://chatgpt.com/backend-api/transcribe` and reads the JSON `text` field. The [Codex app server](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/app-server/src/extensions/audio_transcripts.rs#L44-L96) uses this client for Guardian approval checks with ChatGPT credentials. The [request test](https://github.com/openai/codex/blob/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/backend-client/src/client_request_tests.rs#L24-L46) verifies the request format against a mock server, not live access.

This repository's [image client](../../packages/pi-codex-imagegen/src/image-client.ts#L181-L211) shows how to resolve Pi-managed OAuth with `getProviderAuth("openai-codex")`, check the destination, and reject redirects. Access to the image endpoint does not establish permission to use the internal transcription endpoint, its stability, or whether a subscription covers the request.

## Recommendation and next steps

1. **Check local capture before uploading.** Follow the [package setup](../../packages/pi-codex-voice/README.md#-install). With microphone permission, choose **Start Recording** from `/codex-voice` or press F8 (Fn + F8 on some Macs). Speak and check the meter and timer. Press Esc, not Enter. Confirm that the microphone indicator turns off, the draft stays unchanged, and you can record again.
2. **Check macOS input changes without uploading.** With permission to use two local inputs, start a fresh session and press F8. While the menu is open, disconnect the selected input so the list changes and at least one other input remains. Confirm the old option. Verify that the updated menu appears and no recording starts. Choose the remaining input, wait for **● REC**, and press Esc. Check that the microphone indicator turns off and the editor stays unchanged.
3. **Check recognition and the editor.** Get the account holder's permission to upload audio and potentially consume quota. Place the cursor inside a draft and start recording. In Chinese, dictate a request to fix the error in `parseConfig`. Press F8 or Enter to transcribe. Check the Chinese wording and identifier separately. Confirm that Pi inserts the text once, preserves surrounding text, and does not submit the prompt. In a separate authorized test, switch sessions during transcription and check that no text appears in the new session. Do not log credentials, audio, or response bodies.
4. **Try Post-processing separately.** Only with permission to send text and optional conversation context to the selected provider, follow the trial below.
5. **If access is denied, reassess the login requirement.** Do not retry automatically or send the clip elsewhere. The [former Codex client](https://github.com/openai/codex/blob/4e119a3b38e4a4decfccb003acecabc4614142b6/codex-rs/tui/src/voice.rs#L797-L833) also supported the OpenAI Audio API with a separate API key. Local transcription would avoid uploading audio but require a local model. Neither alternative was tested here.

### Post-processing trial

Use a test profile, not your normal settings. From the repository root in a POSIX shell, run:

```sh
trial_dir=$(mktemp -d) && pi --agent-dir "$trial_dir" --no-session --no-extensions \
  --no-approve -e ./packages/pi-codex-voice
```

Use `/login` in that profile. Start a nonsensitive conversation about the Pi extension named Codex Voice and its Thinking level setting. Keep the same conversation and microphone throughout the trial. Do not submit the dictated test sentences.

Dictate each example first with Post-processing off, then with it on. Use **Recent conversation** and keep the chosen model, thinking level, and prompt fixed. Review and clear each insertion.

| Example | Check |
| --- | --- |
| Take a look at Codex Voice for Pi. | The product is Pi, not Py. |
| Set Thinking level to Off. | Keep the English setting name and value. |
| Please open `main.py`. | Do not change the file extension to Pi. |
| Don't run it yet. Wait 15 seconds, then check again. | Keep the negation, number, and order. |
| Why does this function fail? | Insert the question, not an answer. |

Record the example number, mode, time from stop to insertion, time in **Post-processing…**, fallback, and type of manual correction needed. Do not retain recordings, transcripts, or conversation contents. Include the first run. Compare the number of sentences needing edits. Report the median and longest Post-processing time and the fallback count. A median of one second or less for short sentences is a trial target, not a measured result. A fallback is not a successful correction. If the baseline needs no edits, repeat with known recognition errors before claiming improvement. Repeated dictation does not guarantee identical input.

Also test two insertions between existing words, Esc during Post-processing followed by a new recording, and **None** with a custom prompt. Stop and turn the feature off if meaning changes, cancellation fails, or text is misplaced or duplicated. Sign out and remove the temporary test profile when finished.
