# 📝 Pi Notes — Global Agent-Assisted Markdown Notes

[![npm](https://img.shields.io/npm/v/@narumitw/pi-notes)](https://www.npmjs.com/package/@narumitw/pi-notes) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Browse and edit your Markdown notes across projects, folders, and worktrees in Pi.

## ✨ Features

- Keep notes as ordinary Markdown, without built-in note types.
- Work with a live preview and an embedded assistant whose tools are scoped to the open note.

## 📦 Install

Install the extension permanently:

```bash
pi install npm:@narumitw/pi-notes
```

Try it without installing permanently:

```bash
pi -e npm:@narumitw/pi-notes
```

From this repository, install dependencies, build Pi TUI Kit, and load the local package:

```bash
npm install
npm run build --workspace @narumitw/pi-tui-kit
pi --no-extensions --no-skills -e ./packages/pi-notes
```

Pi extensions execute with the same filesystem and process permissions as Pi. Review the package before enabling it; the embedded tool allowlist is a model capability boundary, not an operating-system sandbox.

## 🚀 Quick start

Run Pi in TUI mode, then open the manager:

```text
/notes
```

- Choose **Create a note…** to start blank or from a template. Describe the note's purpose so the assistant can give it a meaningful filename.
- In **Open a note…**, click a visible note or select it with the arrow keys and press Enter. In a short terminal, you can still use the keyboard when only the search field fits. Use the `app.session.delete` binding to review a note before deleting it.
- Choose **Paste a note path…** to insert a note's absolute path into your parent draft. Avoid terminal or display-direction controls in paths because Pi cannot paste them safely.

## Templates

Place Markdown files in `${getAgentDir()}/pi-notes/templates/` and use **Manage templates…** to edit them. Templates supply initial content only; later changes do not affect existing notes.

After pasting into the template editor, review the content and press save again when prompted. Terminal paste framing cannot represent a literal bracketed-paste terminator unambiguously.

On Pi 1.5 or later, supported terminals can show `question` waiting status while the template editor is open. Older hosts keep the editor without this status.

## 🔒 Security and privacy

- The managed notes-root path, note content, child prompts, tool results, and relevant child conversation history are sent to the selected model provider when the embedded agent runs.
- Use a provider available through Pi's normal model and credential files. Providers registered only in the parent session are unavailable to the assistant.
- Avoid concurrent edits from other processes. Revision checks do not provide cross-process locking.
- Deleting a note leaves its child-session history in `pi-notes/sessions/`. Removing or disabling the package leaves all data under `getAgentDir()/pi-notes/` untouched.

Child conversations follow note paths. Renaming keeps the open conversation, but reopening the note loads the destination path's history, if any, or starts a new conversation.

Pi Notes is for individual Markdown notes, not a knowledge base with tags, backlinks, or full-text search. Large documents, attachments, synchronization, and collaborative editing are outside its scope.

## 🔎 Keywords

pi, pi-extension, notes, markdown, embedded-agent, tui

## 📄 License

[MIT](./LICENSE) © narumiruna
