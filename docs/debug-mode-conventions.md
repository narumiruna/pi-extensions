# Debug mode conventions

Packages that need extra diagnostics can offer a default-off **Debug mode**. When enabled, it
writes a private, local log named `pi-<package_name>.log`. An extension may also expose a tool so the
agent can get a safe summary directly or through `codemode`.

Use this guide when adding or changing Debug mode in a package under `packages/`. It does not
require every package to add a setting, logger, or tool. Pi Sync is the reference, not a runtime
dependency for other packages.

## Enablement

- **MUST:** Require explicit user opt-in; a missing, invalid, or `false` value does not enable Debug
  mode. Enabling it must not start extra jobs, change confirmation requirements for existing
  operations, or grant permission to mutate user data. **Verification:** `Test` off, on, invalid,
  and disable behavior plus `Review` of side effects.
- **SHOULD:** Use a top-level `"debug": true` in the package's user settings file and label the row
  **Debug mode** when a Settings UI exists. Do not add a project or environment override by default.
  Follow the [extension settings guide](extension-settings.md) for settings owned by an extension.
- **SHOULD:** Capture the setting on `session_start` for Pi clients, including `/reload` and session
  replacement. A standalone process can load its own setting at a documented owner or job boundary.
  Prefer TUI and RPC for Pi client debug logging and tools. Support print or JSON only for a stated
  need, and never write ad hoc output to stdout.

## Local log

- **MUST:** Use `pi-<package_name>.log`, where `<package_name>` is the part of the unscoped package
  name after `pi-`. For `@narumitw/pi-sync`, the filename is `pi-sync.log`, not `pi-pi-sync.log`.
  For Pi clients, put it under `getAgentDir()`. A companion process may write the same log when it
  serves the same feature and agent directory; identify each writer with a stable `source` field.
  **Verification:** `Test` the target path and any shared writers.
- **MUST:** Append one bounded JSON record per line. Use allowlisted fields such as timestamp,
  source, event, outcome, and duration. Omit credentials, raw errors, paths, remote addresses,
  subprocess output, file contents, and model data. **Verification:** `Review` the record schema and
  `Test` with sensitive inputs, including failures.
- **MUST:** Keep logs local and private (`0600` on POSIX). Reject unsafe targets such as symlinks
  and non-regular files. Do not send logs to telemetry or include them in package-owned sync or
  uploads. Putting a log under `getAgentDir()` does not by itself exclude it from third-party sync
  or backups. Logging is best effort: a failed write must not fail the main operation.
  **Verification:** `Test` permissions, unsafe targets, and write failure; `Review` export paths.
- **SHOULD:** Keep debug and operational logs separate. Use `pi-<package_name>-<purpose>.log` for
  a separate operational log so its owner is clear. Turning Debug mode off stops new debug records
  at the documented boundary, without deleting old ones. Document enablement, the log path,
  supported modes, retention or rotation, and safe cleanup in package-owned guidance.

## Optional agent tool

- **SHOULD:** Name the tool `pi_<package_name>_debug`, replacing hyphens in `<package_name>` with
  underscores. Start with a local `latest` action. For example, a codemode script can call Pi Sync
  with `return await tools.pi_sync_debug({ action: "latest" });`.
- **MUST:** Use Pi's tool API for direct calls and `codemode`; both paths must respect the same
  Debug mode setting and Pi tool allowlist. Register it inactive (`defaultActive: false`) with
  `exposure: "direct"` and activate it at the session boundary when enabled in a supported mode.
  Check the effective setting and session again at execution; explicit tool selection must not
  bypass the guard. Preserve other tools' order and keep the active list stable across ordinary
  turns. When codemode is active, `codemode.mode: "only"` hides the direct declaration but allows
  script calls to an eligible tool. **Verification:** `Test` direct and script calls, `on` and
  `only` modes, disabled and disallowed cases, and session changes; `Review` against the
  [prompt-cache rules](extension-conventions.md#prompt-cache-stability).
- **MUST:** Return bounded, sanitized summaries, not raw log lines or arbitrary file reads. Bound
  how much of the log is read, validate records before use, and distinguish historical evidence
  from a fresh result or missing evidence. A fresh action must be read-only apart from diagnostic
  logging. Tell users before opt-in if the tool can read external services and whether it asks
  for confirmation. Honor cancellation and reject results from replaced sessions.
  **Verification:** `Test` missing, malformed, oversized, and sensitive records; for fresh actions,
  test cancellation, stale sessions, and allowed external operations. `Review` the response and
  error schemas.

## Reference: Pi Sync

[Pi Sync](../packages/pi-sync/README.md#debug-mode) uses `debug: true` in `pi-sync.json`. In TUI and
RPC, the client captures it at session start; the daemon reads it at its next applicable owner or
job boundary. Both write `pi-sync.log`, using `source` to distinguish `pi-sync` from `pi-sync-daemon`.
The daemon's operational `pi-sync-lifecycle.log` is separate and stays in its private runtime
directory. `pi_sync_debug` offers `latest` for a bounded local summary and `recheck` for a read of
the configured remote without a confirmation prompt.
That remote read is specific to Pi Sync, not a requirement for other packages.
