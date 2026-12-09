# 💬 pi-btw — Ask Side Questions Without Derailing the Main Task

[![npm](https://img.shields.io/npm/v/@narumitw/pi-btw)](https://www.npmjs.com/package/@narumitw/pi-btw) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Ask questions in a temporary side thread without adding them to the main Pi conversation.
Only context you explicitly bring back is loaded into the main editor.

## ✨ Features

- Starts a side thread immediately with `/btw <question>` or opens the manager with `/btw`.
- Uses any persisted main-session branch as context without switching branches.
- Supports scrollable answers, transcript search, a clickable jump-to-latest control, follow-up questions, queued steering, and in-memory resume.
- Uses Pi's message components, a native-style working editor border, and a compact footer below the editor.
- Offers fullscreen, split panes with a draggable divider, and a movable, resizable floating window.
- Renders supported Mermaid fences as width-safe, themed Unicode diagrams without a browser or network request.
- Manually previews and imports new main-thread context without stopping main work or rewriting earlier side exchanges.
- Keeps side questions and answers out of the main conversation by default.
- Brings back the latest answer, a question suffix, an exact range, or the complete thread only when requested.
- Uses Pi's current model and thinking level or saved pi-btw choices.
- Offers BTW-only shortcuts, including opt-in keyboard controls for focus, move/resize, and minimize/restore.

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

The package declares `dist/index.ts`, so an unbuilt local checkout must run the build before Pi loads the package directory.
Pi extensions run with the Pi process's user permissions, so install only trusted packages.

## 🚀 Quick start

In TUI mode, run `/btw <question>` to start immediately or `/btw` to choose context and settings first.
The side thread stays separate until you explicitly bring context to the main editor.

## 💬 Commands

| Command | Purpose |
| --- | --- |
| `/btw` | Choose context, start or resume a side thread, or change settings. |
| `/btw <question>` | Start a new side thread immediately with the supplied question. |

Both routes require TUI mode and a model with usable credentials; see [Settings](#-settings).
Only one BTW flow can be open per session; close it before running `/btw` again.
Menus, the context picker, and conversation UI load on first use instead of during Pi startup.
Side questions and selected conversation context are sent to that model's provider.
Bringing context back fills the main editor without submitting; replacing an existing draft requires confirmation.
With BTW focused, Ctrl+C cancels the response and discards the current draft and queued questions. Completed exchanges remain resumable in memory.
While composing, use **Import main updates** (`F9` by default) to preview and confirm new main context; no content is imported automatically.
Imports can increase context size and provider cost; see [import scope and branch limits](./docs/workflows.md#import-main-updates).
Read the [workflow guide](./docs/workflows.md) for context selection, importing, copying, search, steering, and draft recovery; `/new`, `/resume`, `/fork`, `/reload`, and restart discard retained threads.

## ⚙️ Settings

By default, `/btw` uses the current session model.
Open `/btw` → **Settings** → **Model** to choose an available model or **Same as main thread** to remove the override.
The searchable picker follows the current Pi model scope and saves immediately without changing the main session model.
A manually configured available model outside that scope remains active and visible until you explicitly choose another option.

You can also edit the user settings file directly:

```text
$PI_CODING_AGENT_DIR/pi-btw.json
```

The normal location is `~/.pi/agent/pi-btw.json`.
`PI_CODING_AGENT_DIR` is an existing Pi setting; pi-btw does not add any environment variables.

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

The `model` value uses `provider/model-id` format.
Only the first `/` is the separator, so model IDs may contain additional slashes, such as `openrouter/anthropic/claude-sonnet`.
The configured model must exist in Pi's model registry and have usable credentials.
If it is missing or unauthenticated, pi-btw warns and falls back to the current session model.
If neither model is available, `/btw` reports an error and stops.
This selection affects only `/btw`; it does not change the main session model.
Model changes apply when the next new or resumed side thread starts.

Pi calls its reasoning setting the **thinking level**.
In Settings, choose **Same as main thread** to start each new side thread from the main thread's current thinking level.
This is stored by omitting `thinkingLevel` from `pi-btw.json`.

Set `thinkingLevel` only when you want a fixed pi-btw starting level.
Accepted fixed values are `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`.
The initial value and shortcut cycle are clamped to the selected side model's capabilities using Pi's model rules.
Resumed side threads keep their own local thinking level instead of re-syncing with the main thread.
Pi-btw does not read, write, or change the main session's `defaultThinkingLevel`.

`rememberThinkingLevelChanges` controls only persistence for fixed thinking levels and defaults to `true` when omitted.
A side-thread shortcut always changes that side thread immediately.
When a fixed thinking level is selected and remembering is on, the concrete level is written for the next invocation; when off, `pi-btw.json` stays unchanged.
When **Same as main thread** is selected, shortcut changes stay local even when remembering is on.
If a shortcut write fails, the local change remains active and pi-btw warns that it was not remembered.
A failed Settings-screen save instead restores the previous displayed value.

`fullscreenCopyOnSelect` controls only pi-btw's dedicated workspace and defaults to `true` when omitted.
Turn **Copy selection automatically** off to retain highlighted selections and copy them with Pi's effective `app.message.copy` binding.
Pi-btw does not inherit Pi core's setting of the same name because Pi's public extension API does not expose its effective value.

Choose `/btw` → **Settings** → **Side-thread layout**. The change applies the next time a new or resumed side thread opens.
Accepted `layout` values are `fullscreen` (default), `left-pane`, `right-pane`, and `floating`.
**Floating** opens a movable window above the main conversation. In Pi fullscreen mode, click the exposed main editor to focus it, or click the floating window itself to return to BTW. No keyboard shortcut is required. Window controls and links keep their own actions. In Pi regular mode, close the window to return to the main editor unless you configure a usable pane-switch key. A configured key works in either Pi mode if Pi can transfer focus safely.
The window stays above the main view at the same size and position when focus changes. Its only title text is `BTW`: the title is bold and the border uses the theme's accent color when focused; otherwise the title is regular and the border is neutral.
The window icons remain clickable in Pi fullscreen mode. Keyboard maximize/restore is separate and still prefers F5.
When you move the window and close BTW normally, the next floating window uses the saved position and the default size. See the [floating window controls](./docs/workflows.md#floating-window) for save and reset details.

The split pane names identify the side thread's position; the other pane reuses Pi's native main-thread rendering at pane width and stays current while BTW is open.
A single muted divider separates the panes; click either pane or use a configured pane-switch shortcut to move keyboard focus.
The footer below the editor shows **BTW focus** or **Main focus** and shows the switch-key hint only when a configured key is usable.
Main-focus submissions use Pi's normal submission and steering behavior without closing BTW, including when the workspace opens while the main agent is idle.
The footer also shows the selected side model and thinking level when space permits; narrow or short views omit optional fields and hints before the active input row.
Drag the divider with the primary mouse button to resize both panes.
The side-thread share is limited to 20–80% and saved as `sidePaneRatio` when the button is released, independent of whether the side thread is on the left or right.
If the save fails, the workspace restores the last saved ratio and reports the error.
Pi's search and keyboard viewport controls apply to the active pane.
The mouse wheel scrolls the pane under the pointer without moving keyboard focus, and both panes continue redrawing while either pane is active.
If you selected context from the main-thread tree, the main pane still shows the active main thread while the side model receives the selected branch.
Pane layouts collapse to the side thread alone below 80 terminal columns and return keyboard focus to it.

### Keybindings

Open `/btw` → **Settings**, select a shortcut row, and choose **Edit key combination…**. Type a key name such as `ctrl+q` or `f6`; this is not a key-recording prompt.
The **Move/resize window shortcut** and **Minimize/restore window shortcut** rows appear only when **Side-thread layout** is set to **Floating**.
The three opt-in actions show **Unbound** when not configured. Choose **Clear shortcut** on one of those rows to remove only its override. Other shortcut rows use **Restore default**.
Changes save immediately and apply when opening or resuming BTW, without `/reload`. Escape cancels an unfinished edit, not earlier saves.
The literal `/btw settings` remains a side question, not a settings subcommand.

| JSON field under `keybindings` | Default | Action |
| --- | --- | --- |
| `exit` | `ctrl+c` | Cancel and leave the side-thread workspace, including its nested dialogs. |
| `cycleThinkingLevel` | Inherit Pi's `app.thinking.cycle` | Cycle supported levels while composing or generating. |
| `bringToMain` | `ctrl+r` | Open the bring-to-main chooser after a completed answer. |
| `switchPane` | Unbound | Switch focus between BTW and the main editor in floating or split layouts. |
| `moveResizeWindow` | Unbound | Enter or exit keyboard adjustment mode in a normal-sized floating window. |
| `minimizeWindow` | Unbound | Minimize the floating window or restore it. |
| `importMainUpdates` | First available `f9`, `f10`, or `f11` | Preview and confirm main updates while the side composer is idle. |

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

You can also explicitly set the former choices, `f6`, `f10`, and `f4`, for these actions, respectively, if they do not conflict with Pi or BTW bindings. For example, `importMainUpdates` can still fall back to `f10` when `f9` is unavailable and `f10` is free.

Each override accepts one Pi key name with optional `ctrl`, `shift`, `alt`, and `super` modifiers; modifier order and letter case do not matter.
Letters, digits, Pi special keys and symbols are recognized, except the literal `+`, which Pi's matcher cannot parse as a base key.
Function keys `f1`–`f12` and Escape accept no modifiers; Clear accepts only no modifier, Shift, or Ctrl.
Actual availability depends on the terminal; `super` and some modified combinations require extended keyboard reporting.

Settings rejects ordinary typing keys and keys that conflict with another BTW action or a reserved Pi binding in the selected layout. Reserved bindings include editing, selection, search, scrolling, and enabled manual copy; the floating layout also reserves Pi application bindings.
Pi's explicitly configured printable thinking shortcuts remain inherited for compatibility.
If a saved key for an opt-in action later conflicts, Settings marks it **Unavailable**. BTW does not replace it with another key. A rejected override does not reserve its key for other actions. For example, if conflicting window overrides leave `f9` free, `importMainUpdates` can use it. An unavailable shortcut has no activation hint.
The pane-switch action has no effect in the fullscreen-only layout or in a split that has collapsed to one pane. An unrelated dialog or overlay keeps its focus.
An explicitly unbound Pi thinking action stays unbound. When editing `pi-btw.json` directly, remove an override field to restore its default. Neither saving nor resetting modifies Pi's global keybindings.
**Ctrl+C cancels BTW when it has focus**, even after configuring another exit key. With Main focus in a floating workspace, Ctrl+C keeps Pi's native action. Shortcut handling does not interpret bracketed-paste payloads as commands.

### Persistence

Reading a missing settings file has no side effects.
Pi-btw creates it only after a Settings change, a remembered shortcut change, a divider drag, or a normal close after moving the floating window.
Within one Pi process, saves run in order and publish atomically through a same-directory temporary file and rename.
Saves preserve other recognized settings and unknown fields.
Malformed or invalid files block saves and remain unchanged.
Files must be valid UTF-8 and no larger than 64 KiB.
Separate Pi processes and external editors are outside the in-process ordering boundary.
The file is read for every `/btw` invocation, so edits apply without `/reload`.

## 🚧 Limitations

- `/btw` supports TUI mode only.
- The side model does not execute tools. Answers appear only after the response completes, not token by token.
- Only the active pane receives keyboard input; hovering or scrolling over the other pane does not move focus.
- Resume state is memory-only and lasts only for the current extension instance.
- Main-conversation context is a limited text snapshot, not the complete session; see [context scope](./docs/workflows.md#choose-context-and-resume-threads).
- Clipboard access depends on Pi's host helper, the operating system, and the terminal.
- The dedicated split workspace uses a separate TUI instance and BTW-owned private host-layout access because Pi has no public workspace-composition API; see the [core-alignment handoff](./docs/core-alignment.md) for tested safeguards, exact limits, and proposed APIs. This intentionally deviates from Pi's advice against a second terminal renderer: only one renderer owns the terminal at a time, without an official support guarantee. The [shared fullscreen handoff record](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/docs/fullscreen-handoff.md) records the Kit physical-lifecycle contract, two-consumer proof, release guards, and physical-terminal limits; layouts, input, and domain state stay in BTW.
- Pi does not expose all effective renderer options or a public clipboard-read callback. BTW uses native automatic wheel behavior but does not inherit private host wheel overrides or right-click clipboard paste.
- Conversation appearance follows native defaults, not custom host editor/footer extensions or private padding settings. BTW uses one-cell message padding and zero-cell editor padding; see the [appearance reference and before/after frames](./docs/native-appearance.md).
- Malformed, unsupported, or oversized Mermaid diagrams remain readable as fenced source; partial parses also show a warning.
- Pi versions before 0.85 omit the clickable jump-to-latest control.

## 🗂️ Package layout

```text
packages/pi-btw/
├── src/                               # Authoritative implementation and helpers
│   ├── index.ts                       # Thin Pi entrypoint
│   └── btw.ts                         # Side-thread lifecycle and command
├── dist/                              # Generated Jiti runtime
├── docs/                              # Workflows, appearance evidence, and core-alignment handoff
├── scripts/build-runtime.mjs          # Runtime builder
└── test/                              # Behavior and lifecycle coverage
```

The generated runtime is built from `src/index.ts` and does not import back into `src`.

## 🔎 Keywords

Pi extension, Pi coding agent, AI coding agent, side question command, agent chat workflow, TypeScript Pi package, npm Pi extension.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
