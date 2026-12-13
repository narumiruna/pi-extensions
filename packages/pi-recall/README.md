# 🧠 Pi Recall — Save and Reuse Messages Across Sessions

[![npm](https://img.shields.io/npm/v/@narumitw/pi-recall)](https://www.npmjs.com/package/@narumitw/pi-recall) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Save selected user or assistant messages, find them in another Pi session, and quote them into a new draft.
Saved content stays local until you submit that draft.

## ✨ Features

- Save text from the active branch, then search saved messages across sessions.
- Preview a quote before adding it to your draft without submitting it.

## 📦 Install

Install persistently from npm:

```bash
pi install npm:@narumitw/pi-recall
```

Try from npm without installing permanently:

```bash
pi -e npm:@narumitw/pi-recall
```

Try this package from a local checkout:

```bash
npm --workspace @narumitw/pi-recall run build
pi -e ./packages/pi-recall
```

Install only from sources you trust because Pi extensions run with Pi's permissions.

## 🚀 Quick start

1. Run `/recall`, choose **Save a message**, and select a user or assistant message.
2. In any later session, run `/recall` and choose **Recall a saved message**.
3. Preview the result, quote it into the draft, add your instruction, and submit normally.

Save messages before leaving the active branch. Only saved text carries over; images and tool payloads are deliberately omitted.

In the TUI, use `Tab` or `Shift+Tab` to switch between the current working directory, all saved messages, and the current session. Use Pi's `/tree` filter-cycle keys to narrow the list to user or assistant messages.

Type to search by text, role, or session name. Press `Enter` and choose **Preview** to review a match. Press Space to search within the full message.

To delete a message, use Pi's session-delete binding (`Ctrl+D` by default) and confirm. For a full review first, use `Enter` → **Delete…**.

In RPC, choose a scope through the dialogs. Quoting uses Pi's `set_editor_text` request.

A quoted draft uses this form:

```xml
<recalled_message role="assistant" message_timestamp="2026-08-04T12:34:56.000Z">
Original message text
</recalled_message>

The user intentionally recalled and quoted the saved message above.
```

## 🔒 Security and privacy

The canonical user file is:

```text
~/.pi/agent/pi-recall.jsonl
```

Pi's configured agent directory replaces `~/.pi/agent` when applicable.
Saved messages include local source information such as the working directory and session identifiers. The quote includes only the role and original message time as metadata. Check the message text itself for sensitive information before submitting.

If storage is read-only because the file is invalid, fix or move the reported file, then reopen `/recall`.

Deleting a message removes it from canonical `pi-recall.jsonl`.
It is not secure erasure of filesystem blocks, backups, snapshots, temporary copies left by an operating-system failure, or content already quoted into a session.

## 🔎 Keywords

Pi extension, saved messages, message recall, cross-session context, quote manager, JSONL, terminal UI.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
