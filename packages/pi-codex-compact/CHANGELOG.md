# @narumitw/pi-codex-compact

## 0.58.0

### Minor Changes

- [#2463](https://github.com/narumiruna/pi-extensions/pull/2463) [`3897daa`](https://github.com/narumiruna/pi-extensions/commit/3897daae7ab335684a9bc6a4629b7f6035449255) Thanks [@narumiruna](https://github.com/narumiruna)! - Prepare Remote V2 checkpoints over a separate WebSocket when async compaction is enabled and the built-in ChatGPT Codex model compresses tool images. Estimate later tool images as images instead of base64 text so they do not cause unnecessary foreground compaction. A failed or unused background request can still consume quota.

## 0.57.5

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.57.4

### Patch Changes

- [#2426](https://github.com/narumiruna/pi-extensions/pull/2426) [`f6cf4db`](https://github.com/narumiruna/pi-extensions/commit/f6cf4dbc2e8ca65436dce0083b6d3e013b609ad1) Thanks [@narumiruna](https://github.com/narumiruna)! - Let the next eligible turn prepare a fresh Remote V2 checkpoint after tree navigation cancels an unclaimed job. Both requests can consume quota. Avoid unnecessary foreground requests caused by local tool metadata on built-in Responses adapters, and skip background preparation for compressed Codex tool images that require WebSocket. Committed async threshold checkpoints can now report the outcome in `details.asyncDecision`.

## 0.57.3

### Patch Changes

- [#2418](https://github.com/narumiruna/pi-extensions/pull/2418) [`a6c26ee`](https://github.com/narumiruna/pi-extensions/commit/a6c26ee8b0d68094bdcaf1e689b01fb4371fd4b5) Thanks [@narumiruna](https://github.com/narumiruna)! - Fix blocked compaction after switching from a Responses checkpoint to a Pi-native model. Explicitly select Summarize to carry the recovered text into the first native summary. During an issuer outage (HTTP 503), the TUI can offer visible-only compaction. Accepting it drops older history from active context with no automatic restore.

## 0.57.2

### Patch Changes

- [#2389](https://github.com/narumiruna/pi-extensions/pull/2389) [`dd22f21`](https://github.com/narumiruna/pi-extensions/commit/dd22f2191fa106f0a2ebe45d1fae0ee2b429999c) Thanks [@narumiruna](https://github.com/narumiruna)! - Bound the account check for ready async checkpoints and stop waiting for credentials or a stalled provider when compaction is cancelled or times out. Keep checkpoint recovery available after a foreground request times out.

## 0.57.1

### Patch Changes

- [#2382](https://github.com/narumiruna/pi-extensions/pull/2382) [`d75c3f9`](https://github.com/narumiruna/pi-extensions/commit/d75c3f952e807ae90bf85b8cabb7403b25560881) Thanks [@narumiruna](https://github.com/narumiruna)! - Use Pi's text extraction helper in Codex Compact, Codex Voice, Illustrate, and Starship without changing separators. Files uses Pi's page navigation when available and keeps the same keybindings and page size on older hosts. Subagents uses Pi's RPC types and model output limits.
- Updated dependencies [[`f830362`](https://github.com/narumiruna/pi-extensions/commit/f830362deb079215b7b76ec9835ff57c738f9119), [`cabdf09`](https://github.com/narumiruna/pi-extensions/commit/cabdf098c0ed3ac21f61016a2e56575bc8dbf295)]:
  - @narumitw/pi-tui-kit@0.80.1

## 0.57.0

### Minor Changes

- [#2373](https://github.com/narumiruna/pi-extensions/pull/2373) [`e3b3a08`](https://github.com/narumiruna/pi-extensions/commit/e3b3a084a027785e5873b0719d105da0b487e371) Thanks [@narumiruna](https://github.com/narumiruna)! - Add opt-in async compaction for Remote V2. Prepare a checkpoint while work continues and reuse it at Pi's automatic threshold without losing later messages or tool results. Background requests can consume quota even when discarded. Keep a v4-compatible version for replay after turning async compaction off.

## 0.56.18

### Patch Changes

- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.56.17

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.56.16

### Patch Changes

- d5c96ea: Reuse the leading prompt from an earlier `context_with_system` hook during Codex Remote V2 threshold compaction, including after a model switch. Fall back to the saved transcript when replaying a merged prompt could duplicate system updates.

## 0.56.15

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.56.14

### Patch Changes

- e0779a2: Reuse Pi's session cache key and transcript prefix for Codex Remote V2 compaction. Keep compressed tool images on WebSocket when using the built-in ChatGPT Codex route. Keep later prompt and tool updates in place when replaying checkpoints. Respect run-only prompt overrides during automatic compaction and keep rejected routes paused across transport changes.

## 0.56.13

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.56.12

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.56.11

### Patch Changes

- aede3f3: Load the selected remote compaction transport on first use instead of loading all transports at startup.

## 0.56.10

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.56.9

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.56.8

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.56.7

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.56.6

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.56.5

### Patch Changes

- 7f53ac0: Forward session reasoning effort to Codex compaction requests and accept Azure retained developer messages.
- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.56.4

### Patch Changes

- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 0.56.3

### Patch Changes

- 6b89b6a: Deduplicate Remote V2 compaction items independently of JSON object-key order while still rejecting differences in content or other fields.

## 0.56.2

### Patch Changes

- 92f0fa5: Preserve opaque checkpoint replay, repeated compaction, and recovery after switching models within the same issuing provider and authorized Responses API/profile. Transfer checkpoints through their issuer as persistent plaintext summaries when switching providers, and stop safely if transfer cannot complete. Keep projection validation and in-flight ownership cancellation.

## 0.56.1

### Patch Changes

- 56174af: Allow bookkeeping entries appended during compaction without mistaking them for a changed conversation or branch, including active Goal usage snapshots. Preserve cancellation when context, ancestry, effective instructions, tools, or lifecycle ownership changes.

## 0.56.0

### Minor Changes

- 3d3a328: Keep checkpoint-aware recovery first, then use Pi-native compaction if the recovery request fails, times out, or returns invalid output. Native fallback may lose older context stored only in the opaque checkpoint and can consume additional quota. Explicit Cancel, cancellation, stale ownership, and checkpoint projection or backend integrity failures still preserve history by cancelling compaction.

## 0.55.2

### Patch Changes

- 783bb3f: Continue work after successful automatic Context Management compaction without another user message. Reuse Pi-owned retries and queued work, or append one persisted continuation message through the settlement boundary, with at most one forced continuation per user run. Preserve cancellation, exact checkpoint replay, and normal tool access; manual compaction and other protocols remain unchanged.
  
  Replace the maintenance request's fixed `OK` reply with a concise work handoff and request-local tool restrictions. Additional inference and tool actions can consume quota; hosted model compliance and the root cause of issue #1538 remain unverified.

## 0.55.1

### Patch Changes

- 6353f10: Use Pi's finalized retained context for checkpoint fingerprints. Safely replay older raw-fingerprinted checkpoints by verifying their saved transcript snapshot before projecting preexisting context edits and nested compaction summaries. Preserve history and report actionable recovery when projection cannot be verified.

## 0.55.0

### Minor Changes

- f59e6a8: Pause repeated session-route attempts after an exact OAuth compaction rejection without disabling checkpoint replay. Add Checkpoint recovery (default Summarize, optional Cancel): recover opaque history through a bounded normal inference summary, or cancel without replacing history if recovery is unsafe or unsuccessful. Preserve existing auto routing and native fallback for sessions without checkpoints.

## 0.54.0

### Minor Changes

- 4451826: Add experimental opt-in `context-management` compaction through the active Responses provider, including official ChatGPT OAuth on compatible backends. Persist the latest stream-completed checkpoint and its exact safe output suffix, preserving default routing and legacy checkpoint replay. Handle Codex's successful `response.done` terminal event, request stateless reasoning encryption without changing thinking effort or dropping other include fields, and require replayable encrypted reasoning after terminal backfill before publication. Bound and cancel maintenance inference requests, reject partial or unsafe output, and retain native fallback without switching credentials or protocols. Prevent stale session cleanup from clearing replacement-owned status.

### Patch Changes

- 094174c: Explain operation-specific ChatGPT OAuth compaction rejections while preserving Pi-native fallback, existing routes, and opaque checkpoint replay. Redact resolved request credentials from fallback warnings and document safe recovery without claiming remote authorization is fixed.

## 0.53.3

### Patch Changes

- 8abd5b7: Keep generated extension runtime graphs inside Pi's Jiti-loaded TypeScript path to avoid duplicate peer-runtime evaluation during startup. Add measured generated runtimes for Context Management, Herdr, and TypeSafe Search.

## 0.53.2

### Patch Changes

- 67a3049: Adapt provider, transcript, usage, deferred-tool, and telemetry behavior to Pi's current runtime contracts, including accurate cache-warming accounting and exclusion from ordinary generation traces.

## 0.53.1

### Patch Changes

- eeede25: Allow managed npm installs without physical Pi peer packages to open the settings menu.

## 0.53.0

### Minor Changes

- 2edfea9: Support explicit Codex Responses compatibility profiles for custom Pi model APIs, including safe checkpoint replay authorization and migration of earlier checkpoints.

## 0.52.0

### Minor Changes

- ac74542: Add Remote V2 and unary Responses Compact routing for OpenAI Codex, OpenAI, Azure OpenAI, and compatible custom providers while preserving existing checkpoints.

## 0.51.3

### Patch Changes

- Updated dependencies [40182e5]
  - @narumitw/pi-tui-kit@0.59.0

## 0.51.2

### Patch Changes

- 3346683: Publish generated lazy chunks at the JavaScript paths referenced by each extension runtime so deferred menus and implementations load correctly through Pi's Jiti loader.
- Updated dependencies [b9eba3a]
  - @narumitw/pi-tui-kit@0.58.0

## 0.51.1

### Patch Changes

- dadebf1: Clarify that Remote V2 eligibility comes from the active model's `openai-codex-responses` API declaration.

## 0.51.0

### Minor Changes

- 9645603: Detect remote compaction support from the active model's `openai-codex-responses` API capability instead of its provider name, while preserving exact model-ID checkpoint replay across persisted summary wording versions.

## 0.50.2

### Patch Changes

- dc4f90e: Load each extension from a generated source-mapped Jiti runtime while preserving first-use feature boundaries.

## 0.50.1

### Patch Changes

- f16abec: Preserve Codex Remote V2 replay and repeated compaction after session resume when Pi interleaves older compaction summaries with the newest checkpoint's retained messages.

## 0.50.0

### Minor Changes

- 26e91f9: Promote the extension to stable, include it in root Git installations, and remove its experimental startup warning.
