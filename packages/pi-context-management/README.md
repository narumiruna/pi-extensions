# 🧠 pi-context-management — Summary-Free Context Rollover for Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-context-management)](https://www.npmjs.com/package/@narumitw/pi-context-management) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Start a fresh model context without replacing Pi's append-only session.

> **Experimental:** Context rollover intentionally omits an automatic summary and can lose working detail if the model does not save or recall it correctly. Keep backups of important sessions and notes.

## ✨ Features

- Opt into summary-free rollover at Pi's compaction boundaries.
- Recall older branch history and keep notes that can diverge across forks.

## 📦 Install

Install persistently from npm:

```bash
pi install npm:@narumitw/pi-context-management
```

Try the published package without installing:

```bash
pi -e npm:@narumitw/pi-context-management
```

Build and try a local checkout from the repository root:

```bash
npm --workspace @narumitw/pi-context-management run build
pi -e ./packages/pi-context-management
```

Do not load a global npm installation and the local workspace at the same time.
Pi extensions run with your user permissions; review third-party extension source before installing it.

## 🚀 Quick start

1. Install or load the extension.
2. Run `/context-management`, open **Settings**, and turn on **Experimental context management**.
3. Ask the model to preserve durable decisions with `context_management_update_notes` before it calls `context_management_start_new_context`.

Disable other extension-owned compaction routes while using this strategy because multiple `session_before_compact` handlers can conflict.

See the [context management guide](docs/context-management.md) for rollover, storage, recovery, limits, and privacy details.

To enable rollover before starting Pi, set `{"enabled": true}` in the global settings file (normally `~/.pi/agent/pi-context-management.json`). In RPC mode, use `/context-management` to find the settings path.

## 🔒 Security and privacy

Pi session files store notes and context metadata as plaintext with the rest of the local session.
Anyone who can read the session can read those notes.
The recall tool sends selected history or notes to the active model provider as a tool result; it does not detect or redact secrets already present in messages or notes.

## 🚧 Limitations

- Pi chooses compaction thresholds and the retained suffix, so usable capacity can differ from the model-facing estimate.
- Continuation starts in a later model turn rather than resuming atomically inside the interrupted turn.

## 🔎 Keywords

Pi extension, context management, context window, summary-free compaction, memory, notes, history recall.

## 📄 License

[MIT](LICENSE)
