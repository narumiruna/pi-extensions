# 📈 pi-progress — Keep Multi-Step Work Visible

[![npm](https://img.shields.io/npm/v/@narumitw/pi-progress)](https://www.npmjs.com/package/@narumitw/pi-progress)
[![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Pi Progress shows a focused, branch-aware progress list above Pi's editor.

![Pi progress widget for CSV export, with two completed steps, one in progress, and one pending](https://github.com/user-attachments/assets/e4d83cad-d846-4e48-a047-b2a907662035)

In this CSV export example, implementation is complete, testing is in progress,
and documentation is still pending.

> [!WARNING]
> Remove `@narumitw/pi-todo` before installing this package.
> Loading both packages exposes independent tools and widgets with competing progress guidance.

## ✨ Features

- Check what is in progress and what needs your help before work can continue.
- Pin the list during a long task or hide individual steps without canceling work.
- Pick up where you left off when you return to a branch.

## 📦 Install

For a new persistent user installation:

```bash
pi install npm:@narumitw/pi-progress
```

Try the package without installing it permanently:

```bash
pi -e npm:@narumitw/pi-progress
```

Build and load an unbuilt repository checkout:

```bash
npm --workspace @narumitw/pi-progress run build
pi --no-extensions -e ./packages/pi-progress
```

Pi extensions run with the user's permissions; install only trusted code.

### Migrate from pi-todo

First confirm the replacement is available:

```bash
npm view @narumitw/pi-progress version
```

If the command returns `404`, keep `pi-todo` installed.
Otherwise, exit Pi and migrate the same persistent scope in order.
For a user installation:

```bash
pi remove npm:@narumitw/pi-todo
pi install npm:@narumitw/pi-progress
```

For a project installation originally created with `pi install -l`, run from that project:

```bash
pi remove npm:@narumitw/pi-todo -l
pi install npm:@narumitw/pi-progress -l
```

Migrate each scope separately when both are configured.
For temporary npm loading, replace the source without running `pi remove`:

```bash
pi -e npm:@narumitw/pi-progress
```

For local checkout loading, update the checkout, build `packages/pi-progress`, and replace the old `-e` path.
Restart Pi after migration and do not load both package names.
To roll back, remove `pi-progress` from the same persistent scope or restore the old temporary/local source, then reinstall or load `pi-todo`.
Neither migration direction rewrites session or settings files.
Older packages cannot restore new version 5 results; after new updates, prefer a forward fix or resume a branch before the first version 5 update rather than relying on a downgrade to preserve current progress.

## 🚀 Quick start

Ask Pi to perform work with multiple meaningful steps. For example:

```text
Add CSV export, test it with quoted fields, and update the docs. Track progress with update_progress.
```

Treat the list as the model's report, not proof of completion. Pi Progress cannot infer completion or force a tool call.

## 🛠️ Reporting progress

Use `get_progress` with `{}` to read the current branch's steps if you need them after compaction or when resuming a session.
It returns JSON in the same format that `update_progress` accepts, or `{"steps":[]}` if the list is empty.
It reads the most recent successful update recorded on that branch. Failed or pending updates do not replace the saved list.
Reading does not change the list or reopen a hidden widget.

Use `update_progress` to replace the complete list, not to append a step. Include what would unblock a step in its text:

```json
{
  "steps": [
    {
      "text": "Inspect the current implementation",
      "status": "completed"
    },
    {
      "text": "Verify behavior with focused tests",
      "status": "in_progress"
    },
    {
      "text": "Publish the package — waiting for approval",
      "status": "blocked"
    }
  ]
}
```

There is no need to clear completed steps. To intentionally clear saved progress, send `{"steps": []}` rather than hiding the widget.

### Compatibility

The text limit allows an old 300-character step and a 200-character reason to fit together with ` — ` without truncation.
A JSON Schema `maxLength` would count code points rather than grapheme clusters and could reject migrated text.
See the [session decoder](./src/progress-state.ts) for supported historical Progress and Todo results.

Pi Progress no longer inserts a Progress Status message after a compaction or branch summary.
It restores the widget from saved tool results and ignores old reminder entries without rewriting them.
If you restrict available tools, allow `get_progress` alongside `update_progress` so the model can recover missing steps.
The new tool and the removal of old reminders can change the cached prompt prefix on upgrade.

## 🖥️ Widget presentation

Open `/progress` in TUI or RPC mode. Choose **Widget view** to change the whole list or **Task items** to adjust individual steps.

- In fullscreen TUI, click the widget to collapse it, then click the divider to expand it.
- Pin the widget to keep a completion summary visible.
- Choose **Hide widget** to keep the list out of sight across updates. Use `/progress clear` for a temporary dismissal. Neither deletes saved progress.

The widget shares limited terminal space with other widgets. Its size is based on terminal height, not remaining space. RPC uses a fixed size because Pi does not expose client dimensions.

### Automatic compaction

Use **Widget view** → **Automatic compaction** to shrink the list once, without compacting the conversation.
Choose the next consumed user message to compact as soon as Pi picks up input, including user messages sent by extensions. Blocked work and pins can delay compaction.

To wait for a successful reply, choose **Next eligible future user cycle settled**. This excludes a run already in preparation. A later run started by an extension counts if it processes a user message, including a queued follow-up. Custom messages alone, errors, and aborted replies leave the reply rule pending.

Manual context compaction is not a reply. Tree navigation keeps the pending reply rule only if the steps are unchanged. A reply that starts on the new branch can count before navigation finishes. In hosts that do not report the end of maintenance in time, the widget may wait one extra reply.

## ⚙️ Settings

Use `/progress settings` in the TUI. In RPC, use that command to find the settings file and run `/reload` after editing it.
On Pi 1.5 or later, supported terminals can show a `question` waiting status while the screen is open. This does not change step statuses.
Closing the screen does not undo a save, including one already being published. Repair invalid files before saving and avoid concurrent edits from separate Pi processes.

For a custom blocked marker, edit `<Pi agent directory>/pi-progress.json` (normally `~/.pi/agent/pi-progress.json`). For example:

```json
{
  "blockedStyle": { "icon": "◆", "color": "thinkingHigh" }
}
```

Choose a single-cell icon and a foreground theme role. Terminal fonts can render glyphs differently.

To migrate from `pi-todo.json`, copy `enabled`, `displayMode`, `showCompleted`, `maxVisibleItems`, and `showProgress` to the top level of `pi-progress.json`. Existing nested `widget` settings still work; top-level fields take precedence.

## 🔒 Security and privacy

Pi Progress does not start processes, access credentials, or make network requests.
Pi stores progress in normal session tool results. A `get_progress` call returns the full list to the model, including steps hidden in the widget. Session persistence settings apply to these results.
Terminal escape sequences, control characters, and bidirectional display controls are stripped only at the display boundary; stored tool payloads remain unchanged.

## 🔎 Keywords

Pi extension, coding agent, progress tracking, task progress, session widget, TypeScript Pi package.

## 📄 License

[MIT](./LICENSE)
