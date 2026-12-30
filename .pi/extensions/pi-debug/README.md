# Pi Debug

Use `tools.pi_debug({ ... })` in codemode to inspect the current Pi session or drive a separate offline Pi terminal. The `action` selects the target. Do not mix TUI and runtime options.

| Target | Actions | Result |
| --- | --- | --- |
| Current session | `status` (default), `latest`, `show`, `compare`, `checkpoint`, `enable`, `disable`, `clear`, `configure`, `bundle` | `format: "runtime-diagnostics/v2"` |
| Isolated TUI | `start`, `screen`, `send`, `resize`, `reply`, `log`, `inspect`, `baseline`, `diff`, `styles`, `replay`, `stop` | `kind` identifies the result (see [Results](#results)) |

## Setup

Start Pi in the trusted checkout with `pi --tools +codemode`. If codemode is already active, run `/reload` to pick up extension changes. `pi_debug` uses `exposure: "codemode"`: Pi does not declare it as a separate model tool unless you explicitly activate it. The extension does not enable codemode or change your settings.

Use `await api("pi_debug")` to inspect the signature. Await each action in order. Failed calls reject in codemode. Results are limited to 50 KiB and 2,000 lines.

**Migration:** Replace `tools.runtime_diagnostics(args)` with `tools.pi_debug(args)`. The old tool is no longer registered. If you used the old tool directly, use codemode or explicitly activate `pi_debug` with `pi --tools +pi_debug`. If you loaded the old extension by path, use `.pi/extensions/pi-debug/index.ts` instead. The `/runtime-diagnostics` command and existing saved session entries still work.

## Runtime diagnostics

Inspect the current session without `start`, Linux, Bubblewrap or a TUI Kit build. A running test terminal does not change the target. Start with `await tools.pi_debug({})` for a brief report on model routing, cache use, tool availability and provider requests. Ask for specific sections when you need more detail.

```js
const report = await tools.pi_debug({ sections: ["provider", "privacy"] })
if (report.outputNote) return report.outputNote
return {
  action: report.action,
  capture: report.details.providerRequestCapture.enabled,
  privacyPassed: report.details.privacy.passed,
}
```

Direct calls return JSON text. Codemode returns the same report as an object. Large reports omit `details` first, then `findings` and `recommendations` if necessary. Check `outputNote` before reading these fields and `export.sanitized` before sharing a bundle.

| Action | Behavior |
| --- | --- |
| `status` | Returns summary health, findings, recommendations, and requested sections. |
| `latest` | Adds the latest provider request record. |
| `show` | Adds recent provider request records up to `limit`. |
| `compare` | Compares the first and latest retained provider and runtime records, or two selected records with `pair`. |
| `checkpoint` | Appends a runtime snapshot even when nothing changed. Returns its ID in `summary.checkpointId`. |
| `enable` | Enables provider-request capture for the active session branch. |
| `disable` | Disables provider-request capture for the active session branch. |
| `clear` | Clears records from the active reporting window. |
| `configure` | Updates session-scoped `maxRecords` or `maxAgeMinutes`. |
| `bundle` | Returns every detail section as a sanitized shareable JSON bundle, regardless of `sections`. |

Set `detail` to `full` without `sections` to include every section with an ordinary action.
Set `sections` to any combination of `provider`, `cache`, `tools`, `extensions`, `environment`, `timeline`, `context`, `performance`, and `privacy` for targeted evidence.
The `limit` parameter accepts 1 through 20 records for `show` and `bundle`.
The `maxRecords` parameter accepts 1 through 500 records with `configure`.
The `maxAgeMinutes` parameter accepts 1 through 10,080 minutes with `configure`.

### Tool visibility and conflicts

Use `await tools.pi_debug({ toolName: "pi_debug" })` to check one tool. This implies `status` and adds the `tools` section. Without a name, `details.tools.visibility` shows the first 25 registered names and an `omittedCount`.

- `registered`, `exposure`, `active`, and `callable` are separate observations. `callable` checks Pi's nested-tool list at this call, not whether a provider can use the tool directly.
- `lastDeclared` checks top-level declarations in the latest retained provider request. A negative answer requires a complete, recognized list. `lastInTranscript` indicates positive evidence from transcript tools, not a top-level declaration. A missing observation is `null`. If removing controls, trimming whitespace or shortening a name would change it, the capture skips that name and marks the list incomplete. Other exact matches still count.
- `details.tools.catalog` includes local sources. `details.extensions.conflicts` lists exact public tool or command names at multiple entry points, or a package with multiple manifest versions or installation roots. It cannot recover hidden registrations or infer original names from numeric command suffixes.

### Compare two records

For a runtime comparison, use `id` from the last 20 `details.timeline.recentRuntimeRecords`, including manual checkpoints. Save the first ID before changing a model or reloading. IDs distinguish snapshots even when their timestamps match.

```js
const a = await tools.pi_debug({ action: "checkpoint" })
// Make the change under test before taking the second snapshot.
const b = await tools.pi_debug({ action: "checkpoint" })
const pair = { kind: "runtime", from: a.summary.checkpointId, to: b.summary.checkpointId }
const result = await tools.pi_debug({ action: "compare", pair })
return result.outputNote ?? result.details.timeline.comparison
```

For provider requests, use `pair: { kind: "provider", from: a.id, to: b.id }` with two entries from `show` → `details.providerRequestCapture.recent`. Read `details.providerRequestCapture.comparison`. Do not select by `requestIndex`: different branches can reuse the same number.

Differences run from `from` to `to` in the supplied order. Equal, missing, ambiguous or expired IDs on the active branch are rejected. Tool differences report `null` for additions and removals when either list is incomplete or its coverage is unknown. Transcript tools include native Anthropic `tool_addition` blocks and Pi Messages `toolsAdded` declarations.

### Events, latency and context estimates

- `timeline.events.recent` lists lifecycle, provider, first text and tool events. `elapsedMs` starts at the first retained event. Check `omittedCount` before interpreting missing starts.
- `performance` reports the latest agent run, the last completed run, the latest observed request, and the slowest measured tool. Times are milliseconds. First text means the first nonempty text delta, not first byte or first token. Header time and request-to-text time include retries from the payload hook. Tool times use Pi's measured execution duration, not time spent in a queue. Concurrent tools can overlap. If concurrent calls share an ID, their start events and durations cannot be paired. Missing measurements are `null`.
- `context` reports UTF-8 bytes and estimates tokens as `ceil(bytes / 4)`, not billable usage. It measures the live system prompt; skill listing fields, custom sections and distinct prompt rules (including selected, non-hidden tool guidelines) at the last agent-start hook; and replayed tool definitions, chat text and tool output text from the branch projection. It excludes images, thinking and tool arguments. Skill and instruction inputs can overlap the prompt. Do not sum the categories or assume all instructions can be attributed to extensions.

### Command

`/runtime-diagnostics` provides a concise human-readable status in TUI and RPC modes.
It accepts exactly one optional route: `status`, `provider`, `cache`, `tools`, `extensions`, `privacy`, or `help`.
Known routes have argument completion, and unknown or trailing arguments are rejected.
Print and JSON modes reject the command because notifications are unavailable there.
Use the tool for machine-readable output, capture controls, retention configuration, comparisons, and bundles.

### Retention

Capture defaults to 100 records and a 1,440-minute active reporting window.
Retention controls are stored as custom session entries and rebuild from the active branch after reload, resume, or fork.
Automatic pruning and `clear` remove records from the in-memory reporting window.
Pi session custom entries are append-only, so pruning and `clear` do not erase historical custom entries already present in an existing session file.
Checkpoints use the existing branch snapshot history, not the provider window. Provider `clear` does not delete checkpoints.
Timing events are memory-only while capture is enabled, limited to the smaller of 64 events and `maxRecords`, with the same age limit.
To prevent incorrect matches after a start event expires, `pi_debug` keeps a count and a fingerprint for each outstanding call ID until the calls end or the turn ends. Above 500 distinct outstanding IDs, it stops pairing calls for that turn.
Clearing or disabling capture, changing branches, reloading or shutting down resets timing data. Live context and tools can still be inspected without provider capture.
No extension settings file, external log, timer, watcher, or background cleanup task is created.

### Privacy

Reports identify requests by their Pi session entry ID. Provider records retain only a request index, timestamp, session ID, provider and model IDs, a plan marker boolean, numeric byte counts, bounded tool names, tool-list completeness flags, a tool metadata version, HTTP status, and response-header latency.
Diagnostic records do not retain prompts, instructions, message content, tool schemas, tool arguments, HTTP headers, response bodies, credentials, API keys, or authorization values.
Request and tool-definition sizes are retained as numbers rather than serialized content.
Captured display strings are stripped of terminal controls, bidirectional controls, and newlines before retention.
Bundle exports replace every non-virtual source path, every package source reference, and every other path-like source reference with `[redacted-local-path]`.
Ordinary targeted diagnostics keep sanitized source paths available for local troubleshooting.
The `privacy` section reports the provider-field allowlist and bundle source-redaction audit results.

### Limitations

The `before_provider_request` hook exposes the payload at this extension's handler position, so a later extension can still replace it.
A captured payload does not prove that the provider accepted or executed the exposed tools.
Header latency is estimated from the request and response hooks where available. It does not measure first-token time or stream completion.
The hooks do not identify the serving adapter when the selected model is virtual or unknown, so those captures omit latency.
On Pi versions that emit Google HTTP errors, the `google-generative-ai` and `google-vertex` adapters report the error status without headers. They do not report successful HTTP responses.
A reported 429 followed by a silent successful retry remains the last observed status, not the final outcome. No HTTP 200, `retry-after`, or latency is inferred.
The report counts requests with an observed status in `completedRequestCount`, regardless of outcome. The latency average uses only measured samples.

Pi exposes no request identifier, so the extension matches responses by event order.
Retries of the same payload can update its observed status until a reported success, the assistant message ends, a new payload arrives, or the run ends.
Finished requests with no observed response are marked `unavailable`, including silent Google successes.
Restored captures with no response cannot take new events; pending records become `unavailable` and historical `unsupported` labels remain readable.
Retained-window byte totals are `null` when any included request has unknown size data.
Records with `toolMetadataVersion: 1` keep exact names and count recognized transcript definitions in `toolDefinitionBytes`. Older records still show their original counts, but their names may have changed during capture. Tool visibility, tool-definition byte differences and totals that rely on these records are `null`. The status command shows an unknown count as `provider-visible: unknown`, not zero.
Extension visibility includes only public tool and slash-command surfaces, so passive event-only extensions cannot be enumerated.
Inactive tools include an honest generic explanation because Pi does not expose the configuration, filter, or deferred-loading reason.
Per-tool definition sizes are lower bounds over the provider-visible name, description, and parameters because `ExtensionAPI.getAllTools()` does not expose `constrainedSampling`.
Captured provider-request totals measure the actual serialized tool container and include adapter-specific strictness or grammar effects.
A cache finding cannot prove provider cache support and should be interpreted with the selected provider and model documentation.

## Isolated TUI

Use Linux with Bubblewrap (`bwrap`) and the Node.js version in [`.node-version`](../../../.node-version). From the repository root, install the workspace dependencies and build Pi TUI Kit:

```sh
npm install
npm run build --workspace @narumitw/pi-tui-kit
```

Ask Pi to run this codemode script. Await each action in order. After `start` succeeds, use `finally` to release the terminal even if a later step fails.

```js
await tools.pi_debug({ action: "start", extensions: ["pi-notes"] })
try {
  const info = await tools.pi_debug({ action: "inspect" })
  if (!info.commands.includes("notes")) throw new Error("Missing notes command")
  await tools.pi_debug({
    action: "send", text: "/notes", keys: ["Enter"],
    waitFor: { contains: "Create a note", cursor: "hidden", stableMs: 80 },
  })
  await tools.pi_debug({ action: "resize", cols: 42, rows: 12 })
  const screen = await tools.pi_debug({ action: "screen" })
  if (screen.kind !== "screen") throw new Error("Pi exited")
  return { cols: screen.cols, rows: screen.rows, hasNotes: screen.text.includes("Pi Notes") }
} finally {
  await tools.pi_debug({ action: "stop" })
}
```

The script returns `{"cols":42,"rows":12,"hasNotes":true}` instead of all intermediate screens.

### Results

Check `kind` before reading screen fields.

| `kind` | Data |
| --- | --- |
| `screen` | `cols`, `rows`, `status`, `tuiMode`, `pendingReplies`, `cursor`, `text`, `truncated`. The cursor is a one-based `{ col, row }` or `null` when hidden. `text` contains the visible rows without the status header. |
| `log` | `events`, an array of up to 20 lifecycle events without prompt or reply text. |
| `inspect` | Child only: selected extension load status, registered extension tools and commands, events, error categories, and screen status. No screen contents, prompts or exception messages. |
| `diff` | Changed rows with one-based `row`, `before` and `after`, plus dimension and cursor changes. A missing row is `null`; a blank row is `""`. |
| `styles` | Rendered spans with inclusive one-based `row`, `startCol` and `endCol`; foreground/background palette index, RGB hex or default (`null`); bold, italic and inverse flags. |
| `replay` | Frozen step count and one result per run with starting size, checks, status and, on failure, the step and reason. |
| `stopped` | `stop` completed. |
| `exited` | Pi exited normally during an action. Start a new session to continue. |

In existing scripts, replace `screen.includes("Pi Notes")` with `screen.text.includes("Pi Notes")`. Test `screen.status === "idle"` or `screen.pendingReplies === 1` instead of parsing the header. Direct calls still show the original text and header.

### Controls

- `start` defaults to an 80×24 fullscreen Pi session without workspace extensions. Set `tuiMode` to `regular` to test scrollback mode. Use unscoped names from `pi.extensions` in [package.json](../../../package.json), not paths. Pi loads their `src/index.ts` files. Stop and start again to change the selection.
- `send` types `text` first, then presses `keys` in order. It does not add Enter. `resize` requires both `cols` (1–240) and `rows` (1–100).
- `screen` follows fullscreen extensions such as `/btw` until they return control to Pi. `tuiMode` reports the current renderer, not necessarily the startup mode.
- `reply` supplies text to the oldest pending request to Pi's `faux` provider. It cannot answer an extension that creates its own provider. Press `Esc` to cancel a main chat request.
- `start` sets the initial reference screen. If its wait times out, the first captured frame remains the reference. `baseline` replaces the reference only when its wait succeeds. `diff` compares the current visible text to this fixed reference without moving it. Use `styles` for style-only changes.
- `inspect` reads the live child extension registry and up to 20 lifecycle events and 20 runner errors. Startup fails if an extension cannot load. Only errors reported through the extension runner appear in `errors`; check the screen and events for model errors.
- Use `waitFor` on screen actions, `inspect`, `diff` and `styles`. A string matches the snapshot including the header. An object requires **all** supplied conditions at once: `contains` and `absent` search the visible text, `cursor` is a position or `"hidden"`, and `status`, `tuiMode`, and `pendingReplies` must match exactly. `stableMs` (1–2,999) also requires an unchanged frame, including styles. The three-second timeout returns the last screen in the error and leaves the session open.
- Check `truncated` before relying on a large result. Reduce the dimensions or the number of extensions if necessary.
- `stop` discards the session. Cancelling a tool call, navigating the outer session tree, reloading the outer extensions or shutting down Pi also stops it.

### Simulate a reply

Wait for `{ pendingReplies: 1 }` before calling `reply`. These outcomes run offline and never send an HTTP request.

| `outcome` | Effect |
| --- | --- |
| `text` (default), `stream` | Require `text`. Stream sends up to eight chunks, 120 ms apart. Wait for `{ status: "done", pendingReplies: 0 }` to check completion. |
| `http429`, `http500` | Report the simulated status and a provider error. |
| `timeout`, `disconnect` | Simulate a timeout after 300 ms or a disconnect after partial output. Only `disconnect` accepts optional partial `text`. |
| `empty` | Finish with no content. |
| `tool` | Call the sandbox-only `pi_debug_noop` with fixed, empty arguments. Supply a follow-up reply to finish. |

### Replay a regression test

Recording is off by default. Set `record: true` on `start` to keep up to 32 steps or 32 KiB of operations in memory, including typed text, mock replies, keys and waits. The first `replay` freezes the script; `log`, `replay` and `stop` are not recorded. A recording is never exported or added to the runtime bundle. Stopping, aborting the outer agent run, cancelling the TUI call, changing the outer session branch, reloading the host, or exiting the child releases it. This does not erase the outer Pi conversation.

```js
await tools.pi_debug({ action: "start", record: true, extensions: ["pi-notes"] })
try {
  await tools.pi_debug({
    action: "send", text: "/notes", keys: ["Enter"],
    waitFor: { contains: "Create a note", stableMs: 80 },
  })
  const sizes = [{ cols: 80, rows: 24 }, { cols: 42, rows: 12 }]
  const result = await tools.pi_debug({ action: "replay", sizes })
  return result.runs
} finally {
  await tools.pi_debug({ action: "stop" })
}
```

Each run replaces the previous terminal with a fresh sandbox. The final live terminal remains available for inspection. Omit `sizes` to replay at the original size, including recorded resizes. Otherwise specify one to six distinct sizes and do not record a `resize` step. A failed step stops that run, not the remaining sizes. Check each run's `status`: `passed` means the recorded waits succeeded, `ran` means no waits were checked, and `failed` includes a one-based step (starting with `start`). No result implies that the entire layout is correct.

### Isolation and limits

Bubblewrap gives the child a temporary home, an empty `/project` and a separate network namespace with no external network access. It mounts the selected packages, Pi TUI Kit and workspace dependencies read-only. The child does not inherit your Pi settings, sessions or credentials. There is no unsandboxed fallback.

The driver uses Pi's `InteractiveMode` and a virtual terminal. Screens show rendered text; `styles` decodes the renderer’s ANSI attributes, not physical terminal colors, inline images or terminal-specific behavior. The outer Pi session can send tool arguments and results to its provider. Never enter secrets.

## Verification

Run the focused checks from the repository root. The root test suite does not discover project-local extensions.

```sh
npx tsc -p .pi/extensions/pi-debug/tsconfig.json
npx biome check .pi/extensions/pi-debug --error-on-warnings
npx vitest run --config .pi/extensions/pi-debug/vitest.config.ts
```
