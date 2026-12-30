# Pi Debug

Use `tools.pi_debug({ ... })` in codemode to inspect the current Pi session or drive a separate offline Pi terminal. The `action` selects the target. Do not mix TUI and runtime options.

| Target | Actions | Result |
| --- | --- | --- |
| Current session | `status` (default), `latest`, `show`, `compare`, `enable`, `disable`, `clear`, `configure`, `bundle` | `format: "runtime-diagnostics/v2"` |
| Isolated TUI | `start`, `screen`, `send`, `resize`, `reply`, `log`, `stop` | `kind`: `screen`, `log`, `stopped` or `exited` |

## Setup

Start Pi in the trusted checkout with `pi --tools +codemode`. If codemode is already active, run `/reload` to pick up extension changes. `pi_debug` uses `exposure: "codemode"`: Pi does not declare it as a separate model tool unless you explicitly activate it. The extension does not enable codemode or change your settings.

Use `await api("pi_debug")` to inspect the signature. Await each action in order. Failed calls reject in codemode. Results are limited to 50 KiB and 2,000 lines.

**Migration:** Replace `tools.runtime_diagnostics(args)` with `tools.pi_debug(args)`. The old tool is no longer registered. If you used the old tool directly, use codemode or explicitly activate `pi_debug` with `pi --tools +pi_debug`. If you loaded the old extension by path, use `.pi/extensions/pi-debug/index.ts` instead. The `/runtime-diagnostics` command and saved session entries are unchanged.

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
| `compare` | Compares the first and latest retained provider and runtime records. |
| `enable` | Enables provider-request capture for the active session branch. |
| `disable` | Disables provider-request capture for the active session branch. |
| `clear` | Clears records from the active reporting window. |
| `configure` | Updates session-scoped `maxRecords` or `maxAgeMinutes`. |
| `bundle` | Returns every detail section as a sanitized shareable JSON bundle, regardless of `sections`. |

Set `detail` to `full` without `sections` to include every section with an ordinary action.
Set `sections` to any combination of `provider`, `cache`, `tools`, `extensions`, `environment`, `timeline`, and `privacy` for targeted evidence.
The `limit` parameter accepts 1 through 20 records for `show` and `bundle`.
The `maxRecords` parameter accepts 1 through 500 records with `configure`.
The `maxAgeMinutes` parameter accepts 1 through 10,080 minutes with `configure`.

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
No extension settings file, external log, timer, watcher, or background cleanup task is created.

### Privacy

Provider request records retain only a timestamp, session ID, provider and model IDs, a plan marker boolean, numeric byte counts, bounded tool names, HTTP status, and response-header latency.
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
Retained-window byte totals are `null` when any included request has unknown legacy size data.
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
  await tools.pi_debug({ action: "send", text: "/notes", keys: ["Enter"], waitFor: "Create a note" })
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
| `stopped` | `stop` completed. |
| `exited` | Pi exited normally during an action. Start a new session to continue. |

In existing scripts, replace `screen.includes("Pi Notes")` with `screen.text.includes("Pi Notes")`. Test `screen.status === "idle"` or `screen.pendingReplies === 1` instead of parsing the header. Direct calls still show the original text and header.

### Controls

- `start` defaults to an 80×24 fullscreen Pi session without workspace extensions. Set `tuiMode` to `regular` to test scrollback mode. Use unscoped names from `pi.extensions` in [package.json](../../../package.json), not paths. Pi loads their `src/index.ts` files. Stop and start again to change the selection.
- `send` types `text` first, then presses `keys` in order. It does not add Enter. `resize` requires both `cols` (1–240) and `rows` (1–100).
- `screen` follows fullscreen extensions such as `/btw` until they return control to Pi. `tuiMode` reports the current renderer, not necessarily the startup mode.
- `reply` supplies text to the oldest pending request to Pi's `faux` provider. It cannot answer an extension that creates its own provider. Press `Esc` to cancel a main chat request.
- On actions that return a screen, `waitFor` waits up to three seconds for a substring in the snapshot, including its header. A timeout includes the last screen in the error and leaves the session open.
- If `truncated` is `true`, resize to a smaller screen and check again.
- `stop` discards the session. Cancelling a tool call, navigating the outer session tree, reloading the outer extensions or shutting down Pi also stops it.

### Isolation and limits

Bubblewrap gives the child a temporary home, an empty `/project` and a separate network namespace with no external network access. It mounts the selected packages, Pi TUI Kit and workspace dependencies read-only. The child does not inherit your Pi settings, sessions or credentials. There is no unsandboxed fallback.

The driver uses Pi's `InteractiveMode` and a virtual terminal. Snapshots show Pi's rendered text, not physical terminal behavior, colors or inline images. The outer Pi session can send tool arguments and results to its provider. Never enter secrets.

## Verification

Run the focused checks from the repository root. The root test suite does not discover project-local extensions.

```sh
npx tsc -p .pi/extensions/pi-debug/tsconfig.json
npx biome check .pi/extensions/pi-debug --error-on-warnings
npx vitest run --config .pi/extensions/pi-debug/vitest.config.ts
```
