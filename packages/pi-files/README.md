# 🗂️ pi-files — File Context and Edit Restrictions

[![npm](https://img.shields.io/npm/v/@narumitw/pi-files)](https://www.npmjs.com/package/@narumitw/pi-files)
[![Pi Extension](https://img.shields.io/badge/Pi-extension-blue)](https://github.com/earendil-works/pi)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Browse files, attach exact snapshots to the next prompt, and manage allowed edit targets through `/files`. Context selection and edit permission are independent: quoting never authorizes a file, and authorization never loads its contents.

## ✨ Features

- Read project files without attaching them or granting edit permission.
- Review excerpts and Git history before choosing what to send.
- Restrict native edits to selected files, including planned new files.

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

After rebuilding Pi TUI Kit, restart Pi. `/reload` can reuse the previous Kit modules. If another copy of Pi Files is installed, run `pi --no-extensions -e ./packages/pi-files` to test only the local build for one session.

To register the built checkout for later sessions:

```bash
pi install ./packages/pi-files
```

## 🚀 Quick start

In the Pi TUI, run `/files open README.md` to read a project file. Press Space to search and Escape to close the search or the window.

**Link clicks have changed.** Clicking **README** in `[README](./README.md)` now uses Pi's normal link handler. To read the file inside Pi with the mouse, load a compatible [Pi Inline](https://www.npmjs.com/package/@narumitw/pi-inline) alongside Pi Files. In fullscreen mode, click **📄** next to the link and choose **Open in window**. The command works without Pi Inline.

To attach an excerpt instead:

1. Run `/files browse` or press `Ctrl+Shift+X`.
2. Open a file, press `Space` to anchor a selection, and extend it with the arrow keys.
3. When Pi is idle and no messages are pending, press `Enter` to queue the snapshot.
4. Review queued context through `/files`, then submit your request.

You can browse while Pi is busy. Steering and follow-up messages do not include queued snapshots. If you send one while snapshots are waiting, Pi Files asks before attaching them to a later prompt. Choose **No** to keep them queued.

To restrict edits separately, open scope management from `/files`, check files in its dedicated picker, and explicitly apply. End the restriction with `/files off` before running tools such as tests or formatters.

Wait until the agent is idle and no messages are pending before changing permissions. Restored restrictions apply even outside the TUI.

**Breaking change:** Pi Files no longer registers `/file-context`, `/edit-scope`, or `/scope`, with or without arguments. Pi can send unregistered slash names to the model as prompts. Do not submit the old commands to test removal; [update scripts, shortcuts, and saved instructions](docs/migration.md#replace-removed-commands).

In fullscreen mode, click the prompt to send a message without closing the [file viewer](docs/file-context-reference.md#read-a-file). Click the file to focus it again.

**Hiding the Files summary does not clear queued context or end a restriction.** Closing a screen, cancelling, or ending a run also leaves the restriction in place. See the [context workflow](docs/file-context-reference.md) and [scope workflow and recovery](docs/edit-scope-reference.md).

## ⚙️ Settings

Use `/files` → **Settings** → **Viewer focus shortcut** to switch between a floating file and the prompt in either TUI mode. Submit or remove queued context before changing **Open shortcut**, because it reloads Pi.

For compatibility, keep the original user settings files in Pi's agent directory (normally `~/.pi/agent`):

- [Shortcut and editor settings](docs/file-context-reference.md#settings): `pi-file-context.json`
- [Scope settings and persistence](docs/edit-scope-reference.md#settings-and-persistence): `pi-scope.json`

Do not rename them to `pi-files.json`. Run `/reload` after manual edits.

## 🔒 Security and privacy

The supported guard boundary is **unmodified stock Pi CLI tools with trusted extensions**, not arbitrary SDK `baseToolsOverride` or custom `prepareLoadout` implementations.

Stock readers can still access other files. Stock `write` and `edit` require an exact authorized target. Shell tools, codemode, delegation, replacement tools, and unsupported custom tools are blocked, even with `readOnlyHint`. Keep at least one stock direct writer active; native `codemode.mode=only` is unsupported when codemode is active.

The guard does not contain user-issued shell commands, RPC shell calls, extension code, other programs, existing background processes, or filesystem races. **External editing requires project trust and is outside this guard.** The editor runs with your permissions and can modify other files or access services. Selected scope paths and canonical redirects enter a model notice; selected quotes send file text to the model. Inspect content and Git diffs before submission.

See [context data boundaries](docs/file-context-reference.md#security-and-data-limits) and [scope protection and recovery](docs/edit-scope-reference.md#protection-boundary) before relying on either workflow.

## 🚧 Limitations

Submit or remove queued context before migration, reload, session replacement, or shutdown. Scope persists separately; invalid, uncertain, or unsupported restored scope fails closed until repaired or explicitly ended.

Do not rely on `.gitignore` to hide files or treat the context browser as a complete list of scope targets. Deterministic tests cannot establish physical-terminal or untested platform behavior. See [verification](docs/verification.md).

## 🔎 Keywords

Pi extension, file explorer, exact context, Git provenance, edit scope, file allowlist, native editing guard.

## 📄 License

[MIT](LICENSE)
