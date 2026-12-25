# ✨ pi-statusline — Add a Ready-to-Use Powerline Footer to Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-statusline)](https://www.npmjs.com/package/@narumitw/pi-statusline) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Add a Powerline-style footer that works without setup and keeps important Pi, workspace, Git, usage, and time context visible as the terminal narrows.

A representative uncolored layout:

```text
░▒▓ 🤖 sonnet-4 🧠 high 📁 pi-extensions 🌿 main ~2 🪟 ctx 42.0%/200k 🕒 16:42
```

## ✨ Features

- Choose a palette and information level without editing JSON.
- Use a custom layout to split the footer across rows or add token, cache, and cost details.
- Follow active tools and see when Pi is waiting for your input.

> **Need more customization?**
> See [`pi-starship`](https://github.com/narumiruna/pi-extensions/tree/main/packages/pi-starship) ([npm](https://www.npmjs.com/package/@narumitw/pi-starship)).
> It uses [Starship-inspired](https://starship.rs/) TOML and style syntax for deeper control over layout, modules, and colors.
> Choose `pi-statusline` for practical defaults and quick setup.

## 📦 Install

```bash
pi install npm:@narumitw/pi-statusline
```

Try the published package without installing it permanently:

```bash
pi -e npm:@narumitw/pi-statusline
```

Build the generated runtime and try the local package from this repository:

```bash
npm --workspace @narumitw/pi-statusline run build
pi -e ./packages/pi-statusline
```

Install only from sources you trust because Pi extensions run with Pi's permissions.

## 🚀 Quick start

Start Pi and run `/statusline` in the TUI.
Choose **Appearance** to preview palettes with Up/Down. Press Enter to apply or Escape to cancel.
Choose **Information** for a preset layout, or **Advanced → Custom layout** to arrange segments yourself.
**Custom layout changes save immediately.** Closing that screen does not undo them.

### Usage and context

- After compaction, `?/272k` can appear until the next valid assistant response.
- Read `R` and `W` as session totals, but `CH` as the cache hit rate for the latest assistant prompt. Session totals include usage on abandoned branches.
- Use `/statusline status` to check the source of the session cost. Component estimates do not establish exact prompt-cache savings.
  Usage cost is not an account balance, quota, or proof of a charge under a subscription.

## ⚙️ Settings

In the TUI, run `/statusline settings` or choose **Advanced → Edit settings JSON**.
The dialog opens the current JSON, or the defaults if no file exists.
By default, **Ctrl+G** opens Pi's configured external editor. Returning from it only updates the draft.
On all platforms, use an editor command that waits until you finish editing. The dialog reads and removes the temporary file when the command exits. On Windows, use an `.exe` instead of a `.cmd` or `.bat` wrapper. If launch fails, the dialog keeps the draft without trying another editor.
Press **Enter** in the dialog to validate, save, and apply the settings. **Esc** or **Ctrl+C** discards the draft.

For a minimal footer without Powerline decorations, match extension statuses to the model color and keep the terminal background:

```json
{
  "powerlineDecorations": false,
  "extensionStatusStyle": "inherit",
  "segments": ["model", "context"],
  "palette": { "model": { "fg": "#7aa2f7" } }
}
```

After editing the user settings file `<getAgentDir()>/pi-statusline.json` manually, run `/reload`.
See the [configuration reference](./docs/configuration.md) for layout examples and legacy-file handling.

Extensions can supply [semantic status metadata v1](./docs/extension-status-protocol.md) for compact activity indicators.
This changes display only, not the publisher's work, authorization, or recovery policy.

## 🛠️ Troubleshooting

- **Powerline symbols look wrong:** use a font with Powerline glyphs and emoji support or set `powerlineDecorations` to `false`.
- **The footer reports settings warnings:** run `/statusline status`, then `/statusline settings` to fix invalid recognized fields.
- **The footer appears to be replaced:** Pi does not arbitrate footer ownership. Disable `pi-starship` or another footer extension.
- **A custom segment disappears on a narrow terminal:** add an explicit `line_break` to split the row.

## 🔎 Keywords

Pi extension, Pi coding agent, statusline, Tokyo Night, powerline, responsive terminal footer, context usage, prompt cache, cache hit rate, model status.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
