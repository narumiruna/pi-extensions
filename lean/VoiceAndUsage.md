# Pi Extensions: Four counterexamples proved in Lean and reproduced in code

These four counterexamples describe the behavior of commit `d99712c8f5f1d1869d6208e3b0a47b35f6acbcf9` before the fixes, not the behavior of the current branch. File paths are relative to the repository root. The numbers below refer to the proofs in this report, not the four earlier cases in `Verifier.CodexVoice`.

## 1. A microphone index can point to a different device before the user confirms the selection

**Conflict:** `packages/pi-codex-voice/src/recorder.ts:13–24,33–55` (R) pairs each audio index with a name. `packages/pi-codex-voice/src/codex-voice.ts:117–136` (V) uses these pairs to build the menu. For `canReuse` to accept an input, exactly one input must have that name and its index must match. After `await ctx.ui.select` returns, the code still uses the list from before the menu opened to look up the selection and decide whether to cache it. `codex-voice.ts:139,11–13` immediately calls `record`, and `recorder.ts:86–100` passes only the audio index to a new FFmpeg process. The menu entry and the index must refer to the same input. Otherwise, the recording request does not match the name the user confirmed.

**Minimal sequence:**

1. Start in interactive mode on macOS with a successful login check, no cached selection, and no operation in progress. Press F8. The only option is `[0] A`.
2. While the menu is open, change the device list to `[0] B` and leave it unchanged. The replay independently calls the original `microphones()` function to confirm that index 0 now refers to B.
3. Press Enter in Pi's original menu to confirm A. Without listing the inputs again, the extension starts `ffmpeg -f avfoundation -i :0 …` once.
4. Press Esc, wait for the child process to close, and press F8 again. With the same list containing only B, the extension now asks the user to select `[0] B`. It does not start a second recorder.

The cache check worked on the next attempt. **The first launch missed the device change that occurred while the menu was open.**

**Scope of the evidence:** `Verifier.VoiceAndUsage.confirmedNameDiffersFromLiveInput` checks both cases: A stays in place, or B replaces A. In the second case, the old snapshot still accepts and caches A, even though the same index now refers to B. Applying the same check to the current list rejects reuse of A. The model represents devices with recognized listing rows, a single menu option, and the current index mapping. It assumes that the child process has closed before the next query after cancellation.

The replay uses Pi's actual menu and key dispatch, the extension factory, the parser, and the launch arguments. It supplies synthetic FFmpeg stderr, process streams, and login state. The result shows that **the requested index mapped to the wrong input**. It does not prove that a real FFmpeg process would successfully record B. The replay neither captured nor uploaded audio.

## 2. The same remaining quota of 14.5% appears as both 15% and 14%

**Conflict:** `packages/pi-usage/src/providers/zai.ts:40–41,137–155` (Z) creates a percentage record with `remaining = 100 - percentage` and `limit = 100`. For that record, `packages/pi-usage/src/format.ts:691–695,842–849` (F) uses `remaining.toFixed(0)`. In contrast, `format.ts:635–649,358–360` divides by 100 and multiplies by 100 before calling `Math.round`. Both displays show a whole-number percentage for the same unused quota, time window, and report. There is no second sample.

**Reproduction:** Supply one `CREDIT_LIMIT` with `unit: 3, number: 5, percentage: 85.5` and no reset time. The original `queryProviderUsage` returns `remaining: 14.5`. Pass the same object to both original formatters. The detailed report shows `5h window: … 15% left`, while the status line shows `zai 5h:14%`.

**Proof:** `Verifier.VoiceAndUsage.remainingDisplaysDisagree` uses integer quotients and remainders to implement rounding to the nearest value with ties to even. It checks the exponent ranges for both operations. The quotient `14.5 / 100` lies in `[1/8,1/4)`, where the spacing between binary64 values is `2^-55`. Multiplying the rounded quotient by 100 gives a value in `[8,16)`, where the spacing is `2^-49`. The second rounding gives `14.5 − 2^-49`, just below the threshold for rounding up to the next integer. Both paths round nonnegative half-integers up. The difference is the value that reaches the final rounding step. The proof does not model all JavaScript floating-point operations.

## 3. An invalid renewal date on a past plan hides the active plan

**Conflict:** `providers/zai.ts:86–108` (Z) selects the current valid plan only after collecting all candidates. During collection, it processes every `nextRenewTime`. `providers/zai.ts:112–116,205–208` accepts any finite positive number of milliseconds, but the immediate call to `Date.toISOString()` requires a representable date. `packages/pi-usage/src/query.ts:1422–1446` (Q) catches this exception, which is unrelated to cancellation, and discards all plan data. Without a fallback `level`, `providers/zai.ts:56–61` produces no plan note.

**Reproduction:** The first record, `Active`, has status `VALID` and `inCurrentPeriod: true`. The second, `Past`, has status `INVALID` and `inCurrentPeriod: false`. Change only the second record's `nextRenewTime` by adding 1 millisecond to `8640000000000000`. Both values are safe integers. The original value gives `Plan: Active`. With the extra millisecond, the original normalizer throws `RangeError: Invalid time value`. The full query loses only the plan note. The usage data stays the same, and the query itself does not crash.

**Proof:** `Verifier.VoiceAndUsage.inactiveRenewalDropsActivePlan` models candidate eligibility, sequential conversion, JavaScript's `TimeClip` limit, and the outer exception handler. Both records have status fields, so the fallback paths for missing fields do not apply. The model covers positive integer millisecond values and missing values, not date strings.

## 4. The same specified time window appears as both 0 hours and 5 hours

**Conflict:** `providers/zai.ts:40–41,122–130,205–213` (Z) accepts a finite positive number of hours and rounds the duration to the nearest minute. It defaults to 300 minutes only when the input lacks a positive value. `format.ts:691–695` (F) uses the resulting label, but `format.ts:635–649,852–860` treats a normalized duration of zero minutes as missing and uses `5h`. The two displays use the same record, not different default settings.

**Reproduction:** Supply one `CREDIT_LIMIT` with `unit: 3, number: 1/256, percentage: 0` and no reset time. The duration of `60/256` minutes rounds to zero. The report shows `0h window: … 100% left`, while the status line shows `zai 5h:100%`. The code accepts this synthetic boundary value. The provider has not confirmed whether it would return such a value.

**Proof:** `Verifier.VoiceAndUsage.explicitWindowReplacedByFallback` uses units of 1/256 of an hour. It checks normalization of a single window, both display paths, and a 5-hour control case. It converts both labels to minutes for comparison. The selected input and the result of multiplying it by 60 are both exactly representable in binary64.

## Evidence and replay instructions

- Proofs: `lean/Verifier/VoiceAndUsage.lean`, imported by `lean/Verifier.lean`. All four propositions use `decide +kernel`. They use no `native_decide`, proof placeholders, or new axioms. For the first theorem, `#print axioms` lists `propext`, `Classical.choice`, and `Quot.sound`. The other three have no axiom dependencies.
- Toolchain: Lean 4.37.1 (`6be762c4573d467cf3159beda61a8e74cc269a36`), Lake `5.0.0-src+6be762c`. The proofs use only the bundled Std library. `lake-manifest.json` lists no external packages. Both `lake build` and the direct check passed.
- Replay: `lean/voice-usage-replay.mjs` on macOS arm64 with Node.js 26.15.1, Pi 1.10.0, and esbuild 0.28.2. The replay used existing dependencies and prebuilt workspace packages. It kept the original entry points, used a Node.js loader to map `.js` to `.ts`, and used esbuild to transpile TypeScript parameter properties in `pi-usage` in memory. It did not replace the menu logic, parser, validation, query flow, or display calculations. Two simulated HTTP responses supplied the usage data as JSON. The replay made no network connections, used no real credentials, and changed no real settings.
- Full SHA-256 manifest: `lean/voice-usage.sha256`. The script checks the hashes before and after each replay. Thirteen files come from the two packages before the fixes, and four come from the current Pi installation. The table lists the key files.

| Key | Path | SHA-256 |
|---|---|---|
| V | `packages/pi-codex-voice/src/codex-voice.ts` | `d5ba1459e6cd701dc2026cc90539932092e029d2b5b71f9758877512a21371ad` |
| R | `packages/pi-codex-voice/src/recorder.ts` | `99ed8bcd92ce1b37d4cb997c1924ba534d49271a8d68c6cccc4839fe4ea37ad3` |
| Z | `packages/pi-usage/src/providers/zai.ts` | `20123d2a7b15f5c7db603748aac4821ad83c8b517fd4613b278ed77ba80f47ae` |
| F | `packages/pi-usage/src/format.ts` | `d6f2a242f8a8b6926d89691566a2f091d2ee121294002b4859f58207b6636945` |
| Q | `packages/pi-usage/src/query.ts` | `a5ac5305b7bd24fd420c0e63d899a8239b6b919d5d1457e39e79daa0a821a048` |

Run these commands from the repository root after installing the dependencies. The replay requires Git with `--no-lazy-fetch` support, `tar`, and a complete local copy of the revision above. If you have a shallow clone, fetch that revision first. The script uses `git archive` to export the historical versions of `pi-codex-voice` and `pi-usage`. It extracts them into a temporary directory under `lean/.lake/`. It loads the sources from that directory and removes it when the replay ends. You do not need to switch branches. Do not check the historical hashes against the package files on the current branch.

```sh
(cd lean && lake build && lake env lean Verifier/VoiceAndUsage.lean)
fnm exec --using=26.15.1 node lean/voice-usage-replay.mjs
```

The last command replays all four counterexamples by default. Append `voice` or `usage` to run just that group. The full replay and `voice` require macOS but do not need a microphone. On other platforms, run `fnm exec --using=26.15.1 node lean/voice-usage-replay.mjs usage`.

## Scope and limitations

The recursive inventory of the starting directory included untracked files and files outside the diff. It listed 2,840 files by source, test, script, and stylesheet extensions. There were no additional untracked source files at the start. The inventory excluded Git internals, third-party dependencies, build outputs, generated directories, and caches. It was not a full review of all 2,840 files.

The review covered all four source files in `packages/pi-codex-voice/src/` and the entire `test/index.test.ts` file. It also traced the Z.AI provider, query flow, both formatting paths, and relevant test sections in `pi-usage`. Spot checks covered calculations and settings in `pi-goal`, `pi-stamp`, and `pi-ticker`, as well as Pi's shortcut and menu implementations. For most other packages, the review only listed or searched files.

The review did not test physical devices being connected or disconnected, the distribution of real responses from third-party services, Windows hardware, or every possible program input. All four cases have complete proofs and reproductions. The hand-written models do not prove the correctness of the entire TypeScript program or determine which side of each conflict to change.
