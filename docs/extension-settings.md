# Extension settings conventions

Use these conventions when an extension owns user-facing configuration. Keep packages independently
installable: each package owns its loader, validator, persistence, UI, tests, and migration code.

## Alignment with Pi core

Pi core's
[settings documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md)
and
[SDK settings contract](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md#settings-management)
provide the behavioral reference. Keep extension-owned fields out of Pi's `settings.json`, keep in-memory getters and setters synchronous, and follow the persistence rules below rather than copying Pi's private storage implementation.

## File names and locations

Name the active user JSON file after the unscoped package name and use the same basename for project
overrides:

```text
<getAgentDir()>/<unscoped-package-name>.json
<workspace>/<CONFIG_DIR_NAME>/<unscoped-package-name>.json
```

For example:

```text
~/.pi/agent/pi-lsp.json
<workspace>/.pi/pi-lsp.json
```

- Use `getAgentDir()` instead of reconstructing `~/.pi/agent` or reading
  `PI_CODING_AGENT_DIR` directly.
- Use `CONFIG_DIR_NAME` instead of hard-coding `.pi`.
- Check `ctx.isProjectTrusted()` before honoring project settings.
- Do not place mutable settings under an installed package's source directory.
- Do not add `-config` or `-settings` to a new active filename.
- Use variants such as `.local` or state filenames only when they describe a concrete storage
  semantic. Credential sensitivity changes permissions and migration handling, not the basename.

## Terminology and commands

Call user-editable preferences **settings** in new code and UI. Use names such as `Settings`,
`loadSettings()`, `saveSettings()`, and `normalizeSettings()`. Existing `config` names may remain when
renaming would break compatibility or when configuration describes a distinct connection or setup
workflow.

An extension with user-facing settings should expose Settings, Status, and Help as actions in its
primary command's no-argument menu. Add documented direct subcommands only for a concrete payload,
supported non-TUI workflow, compatibility requirement, or frequent unambiguous primary action, as
defined in [`docs/extension-conventions.md`](extension-conventions.md).

`config` may remain as a documented compatibility alias. Do not register a generic `/settings`
command that competes with Pi's built-in command.

## Interactive settings UI

Extensions with multiple directly editable settings should provide a screen matching Pi's built-in
`/settings` interaction pattern. In TUI mode:

- Open the Settings menu action with `ctx.ui.custom()`.
- Follow the [custom-screen framing rules](extension-conventions.md#custom-screen-framing): use the shared top and bottom horizontal rules at normal heights, and retain the active setting or submenu choice at constrained heights.
- Use `SettingsList` from `@earendil-works/pi-tui` with `getSettingsListTheme()` from
  `@earendil-works/pi-coding-agent`; do not rebuild an equivalent selector or reopen
  `ctx.ui.select()` after every toggle, because doing so resets the cursor.
- Represent booleans, enums, and small bounded choices directly as rows.
- Give each row a clear label, current effective value, and concise description.
- Enable search when the list can become difficult to scan.
- Follow the built-in keyboard behavior: arrows navigate, Enter or Space changes a value, typing
  searches when enabled, and Escape closes the screen.
- Apply and persist a change immediately unless the setting belongs to an explicitly transactional
  workflow. Do not label Escape as rollback when earlier changes are already saved.
- Serialize saves in user action order and keep the queue usable after each failure. If persistence
  or runtime application fails, restore the previous displayed and effective value and notify the
  user.
- Use a `submenu`, `ctx.ui.input()`, or `ctx.ui.editor()` for free-form or complex values instead of
  forcing them into a value cycle.
- Use the callback-provided theme and keybindings, and request a render after state changes.

Use the same screen for menu and direct settings routes. See the [image generation settings screen](../packages/pi-codex-imagegen/src/settings-screen.ts) for a working `SettingsList` with bounded framing, ordered saves, and mouse routing. Map visible frame rows to native list rows after clipping rather than using a fixed header offset, and keep the list's returned rows read-only.

## Scope and precedence

When both scopes are supported, resolve effective settings in this order:

```text
defaults -> user settings -> trusted project overrides -> explicit runtime override
```

- Merge objects by recognized field; project arrays replace user arrays unless the setting documents
  another behavior.
- Write only explicit project overrides, not a copy of inherited user settings.
- Make the edited scope and inherited values clear before saving project overrides.
- Prefer the canonical user JSON file for user-facing settings and extension-managed credentials.

## Environment variables

- Do not introduce extension-specific environment variables unless the user or maintainer explicitly
  requires them.
- Do not speculatively mirror JSON fields into environment variables.
- Existing environment variables may remain for backward compatibility; do not treat them as a
  template for new extensions.
- Pi infrastructure variables such as `PI_CODING_AGENT_DIR` are not extension-specific settings.
  Consume their effects through Pi APIs such as `getAgentDir()` rather than reading them directly.
- When an explicitly required environment variable overrides a file value, document its precedence,
  show the effective source without exposing the value, and test both sources.

## Loading, validation, and persistence

- Treat a missing file as defaults, not an error. Loading settings must be side-effect free: do not
  create the settings file, its parent directory, a lock, or a temporary file merely to materialize
  defaults. Create the file only after an explicit user save or setup action.
- Require a JSON object at the top level and validate values at runtime.
- Warn when invalid settings are ignored; a malformed existing document blocks a save rather than being overwritten with defaults.
- Start saves and migrations from the latest valid document and preserve unknown fields.
- Write atomically through a temporary file in the destination directory followed by rename. Do not
  use a hard link as the publication step: Android SELinux denies hard-link creation to Termux's
  `untrusted_app` domain even when ordinary directory writes and renames are allowed.
- Keep the previous file and effective runtime settings when a write fails.
- Coordinate reads with pending writes to the same path so reload or session replacement cannot load
  a pre-write snapshot. Keep queued writes in request order, await their durability boundary before a
  dependent reload or shutdown completes, and ensure a failed write does not poison subsequent reads
  or writes.
- State concurrency scope precisely. An in-process promise queue does not coordinate separate Pi
  processes; add a tested cross-process lock where that product workflow requires one, otherwise
  document in-process ordering without claiming cross-process safety.
- Return or retain storage errors for the command, lifecycle, or UI layer to report through a
  mode-appropriate channel; do not print from the persistence helper.
- Reload settings on `session_start`, including starts caused by `/reload` and session replacement.
- Document defaults, precedence, paths, reload behavior, and accepted values in package-owned
  guidance. The detailed guidance may live in the package README, package-owned documentation, or a
  bundled package-owned skill. Keep the README's Settings section aligned with
  [`docs/readme-conventions.md`](readme-conventions.md), including access instructions when the
  detailed guidance lives elsewhere.

For a filename migration, prefer the canonical file when both names exist. Validate legacy content,
copy its original JSON bytes to the canonical path, install it without overwriting a concurrently
created canonical file, and remove the legacy file only after confirming it did not change.

## Secrets and status output

- Store extension-managed credentials in the canonical user JSON settings file by default; do not
  create a differently named credential file solely because its contents are sensitive.
- Use Pi/provider authentication instead only when the product intentionally delegates credential
  management to Pi or the provider. Follow the environment-variable policy above for environment
  credentials.
- Never place secrets in project settings intended for source control.
- Create, migrate, and replace user settings containing credentials with private file permissions
  (`0600` on POSIX). Preserve those permissions across atomic writes.
- Never display credential values in settings rows, status output, notifications, logs, or errors.
- Show credential presence and source instead, for example `Pi auth`, `environment`, `settings file`,
  or `missing`.

## Non-TUI behavior

`ctx.ui.custom()` is TUI-only. In print, JSON, and RPC modes, the Settings action and any justified
direct settings route must not attempt to open the interactive screen. RPC mode may use
`ctx.ui.notify()` to provide the active settings path. Do not write ad hoc output that would corrupt
JSON protocol output. Keep the settings entry point and access instructions available through the
package README and any supported Status or Help route. Detailed manual instructions may live in the
linked package-owned guidance.

## Verification

Tests for a configurable extension should cover the behavior it implements, including:

- side-effect-free missing-file loads, first explicit-save creation, valid, malformed, and invalid
  settings;
- defaults and user/project precedence;
- project trust gating;
- unknown-field preservation and atomic-write failure;
- secret redaction and private permissions when applicable;
- UI save serialization, rollback after failure, and immediate runtime application;
- top and bottom horizontal rules, callback theme roles, width and height bounds, active-row retention in the main list and value submenus, resize, and invalidation;
- legacy migration and canonical-file precedence when applicable.
