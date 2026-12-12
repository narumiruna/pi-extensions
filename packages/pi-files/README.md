# 🗂️ pi-files — File Context and Edit Restrictions

[![npm](https://img.shields.io/npm/v/@narumitw/pi-files)](https://www.npmjs.com/package/@narumitw/pi-files)
[![Pi Extension](https://img.shields.io/badge/Pi-extension-blue)](https://github.com/earendil-works/pi)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Browse files, attach exact snapshots to the next prompt, and manage allowed edit targets through `/files`. Context selection and edit permission are independent: quoting never authorizes a file, and authorization never loads its contents.

## ✨ Features

- Searchable, read-only file windows that open from a command or a Markdown link in a fullscreen message.
- Project explorer with file-name and content search, exact-line previews, Git history, diffs, and provenance.
- Immutable context snapshots with review and removal before submission, plus whole-file references.
- Checked-file selection, explicit external targets, and new-file reservations for native edit restrictions.
- Branch-owned restrictions restored across reload, resume, fork, tree navigation, and compaction.

## 📦 Install

**Extensions run with Pi's full user permissions. Load only trusted code. This is an in-process guard, not an OS sandbox.** Read the [security boundary](#-security-and-privacy) before enabling restrictions.

Before switching from File Context or Edit Scope, follow the [migration guide](docs/migration.md). Remove or disable predecessor resources in both user and project install scopes, then reload. **Do not co-load Pi Files with either predecessor.**

Install from npm, or load it for one session instead:

```bash
pi install npm:@narumitw/pi-files
# Or, for one session:
pi -e npm:@narumitw/pi-files
```

To use a local checkout, run from the repository root:

```bash
npm install
npm run build
pi -e ./packages/pi-files
```

The root build supplies Pi TUI Kit and generates `dist/index.ts`. After rebuilding Kit, restart Pi. `/reload` can reuse the previous Kit modules. If another copy of Pi Files is installed, run `pi --no-extensions -e ./packages/pi-files` to test only the local build for one session.

To register the built checkout for later sessions:

```bash
pi install ./packages/pi-files
```

## 🚀 Quick start

To read a project file, run `/files open README.md`. In fullscreen mode with mouse input and terminal hyperlinks enabled, you can also click **README** in a message containing `[README](./README.md)`. Press Space to search and Escape to close the search or the window. Viewing a file does not attach it to a prompt or authorize edits.

To attach an excerpt instead:

1. Run `/files browse` or press `Ctrl+Shift+X`.
2. Open a file, press `Space` to anchor an exact line selection, extend it with arrows, then press `Enter` to queue the snapshot.
3. Review queued context through `/files`, then submit the request normally. Snapshots attach once, in selection order.

To restrict edits separately, open scope management from `/files`, check files in its dedicated picker, and explicitly apply. End the restriction with `/files off` before running tools such as tests or formatters.

## 💬 Commands

| Route | Result |
| --- | --- |
| `/files` | Open the common manager for browsing, context review, edit scope, Settings, Status, and Help. |
| `/files browse` | Open the context explorer directly. The configured browser shortcut still works. |
| `/files open <path>` | Read a project text file in a floating window. The rest of the command is one literal path, including spaces. |
| `/files off` | End the edit restriction without changing queued context. |

All routes require TUI mode. Unknown routes, a missing path, and extra arguments to `browse` or `off` are rejected. Scope management and permission changes require an idle agent with no pending messages. RPC, print, and JSON reject the command before custom UI; restored enforcement remains active in all modes.

**Breaking change:** Pi Files no longer registers `/file-context`, `/edit-scope`, or `/scope`, with or without arguments. Pi can send unregistered slash names to the model as prompts. Do not submit the old commands to test removal; [update scripts, shortcuts, and saved instructions](docs/migration.md#replace-removed-commands).

In fullscreen mode, click the prompt to type and send a message without closing the [file viewer](docs/file-context-reference.md#read-a-file). Click the file to focus it again. An accent-colored border and bold title indicate that the viewer has focus. There is no default focus shortcut. Use `−` to minimize, `□` to maximize, `+` or `❐` to restore, and `×` to close. Dragging to select text inside the window excludes its border and the conversation behind it. Regular mode leaves clicks to the terminal. Small terminals use an inline view.

In fullscreen TUI mode, click the **Files** divider or any summary row, including its blank right side, to collapse or expand the widget. Collapse affects only the display; queued context and edit restrictions stay active. The choice survives summary updates and branch navigation, but resets on session replacement or reload. Open `/files` to expand it from the keyboard.

The explorer and checked-file picker remain separate components with different selection keys. There is no combined quote-and-authorize action. Closing a screen, cancelling, or ending a run does not release an applied restriction. See the [context workflow](docs/file-context-reference.md) and [scope workflow and recovery](docs/edit-scope-reference.md) for interaction, mode errors, and limits.

## ⚙️ Settings

Open `/files` → **Settings** for the common Pi `SettingsList` screen. Changes save immediately; Escape does not undo a saved change. Set **Viewer focus shortcut** to switch between a floating file and the prompt in either TUI mode. Leave the field empty and press Enter to clear it. Changes apply to the next viewer without a reload. Only **Open shortcut** is blocked while context is queued because it reloads Pi. **Show hidden files** applies immediately to scope discovery without reload or permission changes.

The two user-only stores deliberately retain their legacy basenames under `getAgentDir()` (normally `~/.pi/agent`):

| File | Setting and default | Detailed reference |
| --- | --- | --- |
| `pi-file-context.json` | `openShortcut: "ctrl+shift+x"`, `focusShortcut: null` (unbound) | [Shortcut and editor settings](docs/file-context-reference.md#settings) |
| `pi-scope.json` | `showHiddenFiles: false`; boolean | [Scope settings and persistence](docs/edit-scope-reference.md#settings-and-persistence) |

These filenames are compatibility exceptions. There is no `pi-files.json`, automatic filename migration, project override, or extension-specific environment variable. Edit the files manually and run `/reload` to apply changes. Defaults do not create files; invalid files are not overwritten, and failed saves preserve the prior effective value. See the linked references for accepted values, ordering, and failure recovery.

## 🔒 Security and privacy

The supported guard boundary is **unmodified stock Pi CLI tools with trusted extensions**, not arbitrary SDK `baseToolsOverride` or custom `prepareLoadout` implementations.

While restricted, stock readers remain available for other files. Stock `write` and `edit` require an exact, freshly validated canonical target. Shell tools, codemode, delegation, replacement tools, and unsupported custom tools are blocked, including tools with `readOnlyHint`. At least one stock direct writer must be active; active native `codemode.mode=only` is unsupported. The extension does not alter active tools or core settings to make a loadout acceptable.

The guard does not contain user-issued shell commands, RPC shell calls, extension code, other programs, existing background processes, or filesystem races. **The user-controlled external editor is outside this guard**, runs with user permissions, and can modify other files or access services. Historical previews remain read-only. Selected scope paths and canonical redirects enter a model notice; selected quotes send file text to the model. Inspect content and Git diffs before submission.

See [context data boundaries](docs/file-context-reference.md#security-and-data-limits) and [scope protection and recovery](docs/edit-scope-reference.md#protection-boundary) before relying on either workflow.

## 🚧 Limitations

Queued context is ephemeral and does not survive reload, session replacement, or shutdown. Submit or remove it explicitly before migration or reload. Scope persists separately; invalid, uncertain, or unsupported restored scope fails closed until repaired or explicitly ended.

Discovery does not implement `.gitignore`. The bounded context inventory is not a complete scope inventory: scope scan errors and limits fail the operation rather than authorize a partial result. Detailed discovery, path, UI, and platform limits remain in the linked behavior references. Physical-terminal and untested platform behavior is not established by deterministic tests; current evidence belongs in [verification](docs/verification.md).

## 🔎 Keywords

Pi extension, file explorer, exact context, Git provenance, edit scope, file allowlist, native editing guard.

## 📄 License

[MIT](LICENSE)
