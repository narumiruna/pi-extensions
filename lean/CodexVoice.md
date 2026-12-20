# Codex Voice verification results

**All four issues were fixed.** The same script reproduced all four issues at commit `07f558a7a` and passed all regression checks on the [fixed version](fixed.sha256). All 22 extension tests passed, as did the TypeScript and Biome checks.

| Issue | Replay result after the fix |
| --- | --- |
| F8 repeats after Esc | Repeat events no longer reopen the microphone, either before or after FFmpeg exits. A new F8 press starts recording normally after FFmpeg exits. |
| WAV size overflow | The recorder stops before accepting a chunk that would exceed the limit. It reports `WAV size limit` and neither encodes nor uploads a partial recording. |
| Pipe read error | While waiting for FFmpeg to exit, the overlay shows `Stopping…` instead of `REC` or `Transcribe`. |
| False silence warning | The meter uses the peak level over each full 120 ms interval. Both ways of splitting the audio into chunks produce the same meter reading and byte-for-byte identical WAV files. |

The next four sections preserve the **evidence from before the fixes**. Source line numbers refer to the files in the [original SHA-256 manifest](sources.sha256). The Lean 4 proofs establish counterexamples in the original model. Tests and replay runs verified the fixes. They do not constitute a formal proof of the revised code.

## 1. An F8 repeat can restart recording after Esc cancels it

**Trigger:** The terminal distinguishes key presses from repeat events and continues to send F8 repeats after Esc cancels recording. This does not mean that every press of Esc restarts recording.

1. Press F8 once and select a microphone. After 0.6 seconds of audio, send the F8 repeat event `\x1b[19;1:2~`. The recording overlay ignores it.
2. Press Esc. The extension sends `q` to ask FFmpeg to exit. Focus returns to the editor.
3. After 30 ms, before the first process emits `close`, send the same repeat event. Do not press F8 a second time.

**Observation:** The user selected a microphone once, but the extension called `spawn` twice. When the second recorder received audio, the overlay showed `● REC` again. This confirms a second recording request. It does not show that every physical device can record two streams at once.

**Conflict:** `index.ts:78–85` explicitly ignores repeats. On cancellation, `index.ts:24–25,125–137` closes the overlay and clears `active` without waiting for `close` at `recorder.ts:83–90,97,114–118`. Once focus returns to the editor, the start handler registered at `index.ts:104–125,141–142` reuses the microphone. Pi checks whether the shortcut matches F8 but does not distinguish a press from a repeat. A repeat from the original key press can therefore start a new recording after cancellation.

The relevant paths in Pi 1.10.0 are `pi-tui/dist/keys.js:418–439,481–516,536–546,954–971`, `pi-tui/dist/tui.js:478–484,865–872`, `pi-coding-agent/dist/modes/interactive/components/custom-editor.js:62–66`, and `interactive-mode.js:1940–1951,2509–2531`. The issue arises from how the extension handles Pi's shortcut events.

Proof: `Verifier.CodexVoice.repeatReopens`, line 117. Replay: `replay.mjs:170–212`.

## 2. A long recording passes validation but does not fit in a WAV file

**Trigger:** The recorder receives 4,294,967,260 bytes of non-silent PCM audio. The user presses F8 to stop, and FFmpeg exits normally. At 48,000 bytes per second, this takes about 24 hours, 51 minutes, and 18.48 seconds. This extreme case does not affect typical short recordings.

**Conflict:** `recorder.ts:100–109,114–124` counts the audio bytes and accepts the complete, non-silent recording when it stops. But `recorder.ts:30–44` must write `bytes + 36` to the 32-bit RIFF size field in the WAV header. The audio byte count alone fits. Adding 36 gives 4,294,967,296, one more than the maximum. With one fewer 16-bit sample, the value still fits.

**Observation:** `recorder.ts:33` throws `RangeError [ERR_OUT_OF_RANGE]`. No upload occurs. `index.ts:127–134` only shows a generic error asking the user to check FFmpeg, login status, and connectivity. It does not identify the cause.

The replay sends the same read-only 65,536-byte Buffer 65,535 times, then sends another 65,500 bytes. The original code processes every sample. The script does not modify `bytes`, replace the WAV encoder, or allocate a full 4 GiB of test data.

Proof: `Verifier.CodexVoice.riffOverflow`, line 163. `fullChunks_spec` verifies the accumulated byte count by induction. Replay: `replay.mjs:233–257`.

## 3. The overlay still shows `REC` and `Transcribe` after recording fails

**Trigger:** After one second of normal audio, a read from the FFmpeg output pipe fails. The process has not yet emitted `close`.

**Conflict:** `recorder.ts:83–101,114–121` records the failure, sends `q`, and stops accepting audio. The recording cannot pass validation, even if FFmpeg exits with code 0. While waiting for the result, `index.ts:27–48,60–85` continues to display the recording state based on the old `phase` and the amount of audio already received.

**Observation:** 120 ms after the error, the overlay still shows `● REC 0:01` and `F8 / Enter Transcribe`. Pressing F8 changes the display to `Stopping…`. Even after the process exits normally, the only result is `Could not record`. No upload occurs. The issue is the misleading status while waiting for `close`, not the rejection of damaged audio.

Proof: `Verifier.CodexVoice.failedStillShowsRec`, line 131. Replay: `replay.mjs:214–231`.

## 4. Changing only the chunk boundaries can make identical audio appear `Silent`

**Trigger:** For 17 consecutive 120 ms intervals, the recorder receives 2,880 samples before each display update. The first 2,879 samples each have a value of 8,224. The last sample is zero. The only difference between the two runs is how the pipe splits the data into chunks.

| Data sent before each update | Display at 2.04 seconds | Result after stopping |
| --- | --- | --- |
| One chunk of 5,760 bytes | 16 lit segments on the meter | Non-silent audio sent to the mock endpoint |
| 5,758 bytes followed by the last 2 bytes in a separate chunk | `Silent` | Non-silent audio sent to the mock endpoint |

**Conflict:** `recorder.ts:100–109,121,128–133` resets `peak` for each chunk but keeps `silent = false` once it receives a nonzero sample. Every 120 ms, `index.ts:15–22,66–73` reads only the `peak` of the last chunk. The display can therefore read zero at every update even when each interval contains a strong signal. This comparison rules out speech followed by silence.

**Observation:** Each run produced 97,920 bytes of PCM audio. The complete WAV files were identical byte for byte. Only the silence warning differed, not the recorded audio.

Proof: `Verifier.CodexVoice.packetizationChangesWarning`, line 179. Replay: `replay.mjs:259` through the end of the file.

## Verification and replay

Run these commands from the project root with the same project dependencies, Node.js version, and Lean toolchain. The replay checks the hashes of `packages/pi-codex-voice/src/index.ts` and related files. It runs the packaged version only if the hashes match `fixed.sha256`. To verify the original version, use a separate copy with `.pi/extensions/codex-voice` from `07f558a7a` and omit the new package. In the first command, replace `fixed.sha256` with `sources.sha256`.

```sh
sha256sum -c lean/fixed.sha256
(cd lean && lake build && lake env lean Verifier/CodexVoice.lean)
node lean/replay.mjs
```

- [Lean proofs](Verifier/CodexVoice.lean): `/home/narumi/src/pi-extensions/lean/Verifier/CodexVoice.lean`. Lean 4.37.1 (`6be762c4573d467cf3159beda61a8e74cc269a36`), Lake `5.0.0-src+6be762c`. The proofs use only the bundled Std library, with no external Lean packages. Both the build and the direct check passed. For all four final theorems, `#print axioms` reported no axiom dependencies. None used `native_decide`.
- [Replay script](replay.mjs): `/home/narumi/src/pi-extensions/lean/replay.mjs`. Node.js 26.15.1, with `@earendil-works/pi-tui` and `@earendil-works/pi-coding-agent` both at 1.10.0. All assertions passed in all four cases. The original manifest lists 10 files. The packaged version also includes the new `src/index.ts` entry point.
- Additional checks: `node_modules/.bin/tsc -p packages/pi-codex-voice/tsconfig.json --noEmit` passed with TypeScript 7.0.2. Vitest 5.1.2 ran `index.test.ts` in isolation with `startVitest`. All 17 original tests passed. With five new tests, four failed before the fixes. All 22 passed after the fixes.

## Scope and limitations

- The review covered all six files in the target directory before the move: `index.ts`, `recorder.ts`, `transcribe.ts`, `index.test.ts`, `tsconfig.json`, and `README.md`. It traced device selection, shortcuts, recording, cancellation, WAV encoding, login checks, transcription, and pasting text into the editor. The review examined every target file in full, not just the file list. It also followed the relevant calls in Pi but did not review entire third-party dependencies or other extensions.
- Lean verified a model of the states and calculations extracted from the code, not the entire TypeScript program. The model uses parsed keys, sequential events, aligned 16-bit PCM samples, and natural number arithmetic. All byte counts in the tests are below JavaScript's safe integer limit. The model distinguishes only zero from nonzero audio levels. It does not model floating-point calculations for meter height, operating system scheduling, or network protocols.
- The script loads the extension from `index.ts`. After the move, this entry point re-exports `codex-voice.ts`. Both versions use Pi's key dispatch, editor, and overlays. The script supplies simulated processes, timers, device selections, test credentials, and `fetch` responses. It does not open a physical microphone, read real account settings, or send network requests. The tests did not establish whether a physical terminal emits this repeat sequence, how hardware behaves on Windows or WSL, how the live service behaves, or how often these cases occur.
