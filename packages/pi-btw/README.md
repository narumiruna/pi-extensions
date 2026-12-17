# 💬 pi-btw — Ask Side Questions Without Derailing the Main Task

[![npm](https://img.shields.io/npm/v/@narumitw/pi-btw)](https://www.npmjs.com/package/@narumitw/pi-btw) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Ask questions in a temporary side thread without adding them to the main Pi conversation.

## ✨ Features

- Explore a different main-session branch without switching branches.
- Ask follow-ups or resume a side thread while you work.
- Work fullscreen, in split panes, or in a floating window.
- Choose what to import from the main thread and what to bring back.

## 📦 Install

```bash
pi install npm:@narumitw/pi-btw
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-btw
```

Build and try this package locally from the repository root:

```bash
npm --workspace @narumitw/pi-btw run build
pi -e ./packages/pi-btw
```

Pi extensions run with the Pi process's user permissions, so install only trusted packages.

## 🚀 Quick start

In TUI mode, run `/btw <question>` to start immediately or `/btw` to choose context and settings first.
For example, try `/btw What trade-offs did we consider?`.

## 💬 Commands

Open `/btw` to resume a thread or change [Settings](#-settings). Close the current BTW workspace before opening another. Side questions and selected context go to the chosen model's provider.

- While composing, use **Import main updates** to preview and confirm new context. Imports can increase context size and provider cost; see [import scope and branch limits](./docs/workflows.md#import-main-updates).
- While the model answers, BTW shows a live Markdown preview. Only the final answer enters the side-thread history.
- After an answer, use **Bring to main** to review the text in the main editor before submitting. Replacing an existing draft requires confirmation.
- **Ctrl+C with BTW focused cancels the response and discards the draft and queued questions**, even if you configure another exit key. Completed exchanges remain in memory only. `/new`, `/resume`, `/fork`, `/reload`, and restart discard retained threads.

See the [workflow guide](./docs/workflows.md) for context selection, copying, search, steering, and draft recovery.

<a id="-settings"></a>

## ⚙️ Settings

Open `/btw` → **Settings** → **Model** to choose a side model or **Same as main thread** to remove the override. Use a model with valid credentials. If a configured model is unavailable, BTW can send your question to the main model instead.

For a fixed starting thinking level, choose a level and turn on remembering if you want shortcut changes to carry over. With **Same as main thread**, shortcut changes stay local to the side thread.

You can also edit `$PI_CODING_AGENT_DIR/pi-btw.json` (normally `~/.pi/agent/pi-btw.json`). For example:

```json
{
  "model": "anthropic/claude-sonnet-4-5",
  "thinkingLevel": "low",
  "rememberThinkingLevelChanges": true,
  "fullscreenCopyOnSelect": true,
  "layout": "left-pane",
  "sidePaneRatio": 0.5
}
```

Use `provider/model-id`, including any slashes in the model ID, such as `openrouter/anthropic/claude-sonnet`.

Turn **Copy selection automatically** off to retain highlighted selections and copy them with Pi's effective `app.message.copy` binding.
Pi-btw does not inherit Pi core's setting of the same name because Pi's public extension API does not expose its effective value.

Choose **Side-thread layout** → **Floating** to keep BTW above the main conversation. In Pi fullscreen mode, click the exposed main editor to focus it or the window to return to BTW. In regular mode, close the window to return to the main editor unless you configure a usable pane-switch key. See [floating window controls](./docs/workflows.md#floating-window) for saving and resetting its position.

In split layouts, click a pane to focus it and drag the divider to resize. If you chose a different branch as context, the main pane still shows the active thread.

### Keybindings

Open `/btw` → **Settings**, select a shortcut row, and choose **Edit key combination…**. Type a key name such as `ctrl+q` or `f6`; this is not a key-recording prompt.
Choose the **Floating** layout first to edit the move/resize and minimize/restore shortcuts. Use **Clear shortcut** to remove an opt-in binding.

The literal `/btw settings` is a side question, not a settings subcommand.

For example, to use F6 to switch, F12 to move or resize, and F4 to minimize or restore, merge these overrides into `pi-btw.json` if the keys are free:

```json
{
  "keybindings": {
    "switchPane": "f6",
    "moveResizeWindow": "f12",
    "minimizeWindow": "f4"
  }
}
```

To restore the former choices, set `switchPane`, `moveResizeWindow`, and `minimizeWindow` to `f6`, `f10`, and `f4` respectively, if free. Check for conflicts with **Import main updates** before assigning `f10`.

Actual availability depends on the terminal; `super` and some modified combinations require extended keyboard reporting.

Finish saving before editing `pi-btw.json` externally. Separate Pi processes and external editors do not coordinate writes.

## 🚧 Limitations

- The side model cannot run tools.
- Main-conversation context is a limited text snapshot, not the complete session; see [context scope](./docs/workflows.md#choose-context-and-resume-threads).
- Clipboard access depends on Pi's host helper, the operating system, and the terminal.
- Pi has no public workspace-composition API. The split workspace uses private layout access and a second TUI, contrary to Pi's advice. Only one renderer owns the terminal at a time, without an official support guarantee. See the [core-alignment handoff](./docs/core-alignment.md) and [shared fullscreen handoff record](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/docs/fullscreen-handoff.md).
- Pi does not expose all effective renderer options or a public clipboard-read callback. Do not expect private wheel overrides, right-click paste, or custom host editor and footer extensions. See the [appearance reference](./docs/native-appearance.md).
- Pi versions before 0.85 omit the clickable jump-to-latest control.

## 🔎 Keywords

Pi extension, Pi coding agent, AI coding agent, side question command, agent chat workflow, TypeScript Pi package, npm Pi extension.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
