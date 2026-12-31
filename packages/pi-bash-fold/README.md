# 📂 pi-bash-fold — Collapsible Bash Output for Pi

[![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Keep manual `!` and `!!` commands in the scrolling transcript without filling the screen with output, even while the assistant is replying.

## ✨ Features

- Preview the last five lines of output below the command, even while it runs. Blank lines and wrapped lines count toward the limit.
- See running, failed, cancelled, and truncated results in the command summary.
- Expand one command in fullscreen mode or toggle all results with Pi's **Expand tools** shortcut.
- Keep pending commands below the summary after compaction, with their expanded or collapsed state intact.

## 📦 Install

This package is not yet published to npm. Pi extensions run with your permissions. Load only code you trust.

From the repository root, try it for one session without loading other extensions:

```sh
pi --no-extensions -e ./packages/pi-bash-fold
```

To keep using the local checkout:

```sh
pi install ./packages/pi-bash-fold
```

This package replaces `.pi/extensions/fold-bash-calls/`. Remove any explicit reference to the old path. If you load all extensions from the repository root, you already have this one. Do not load both copies.

## 🚀 Quick start

1. Enter `!seq 1 8` in Pi. The preview shows lines 4 through 8.
2. Press **Ctrl+O** to see all eight lines. Press it again to return to the preview. This follows your `app.tools.expand` keybinding and also toggles tool results.
3. In fullscreen mode, click **▸** or **▾** in the command summary to toggle just that command. Regular mode leaves mouse input to your terminal.

## 🧭 How it works

Pi still runs the commands and saves their results. `!` includes output in model context; `!!` excludes it. Folding does not change that choice, Pi's output limits, or the agent's `bash` tool.

## 🚧 Limitations

Pi does not expose a custom renderer for manual Bash commands. The extension adapts the current session's chat and pending-message containers. If it cannot recognize the layout, it warns you and leaves Pi's default Bash display in place.

## Verification

From the repository root with dependencies installed:

```sh
npm run build --workspace @narumitw/pi-tui-kit
npm run check --workspace @narumitw/pi-bash-fold
npm exec -- vitest run packages/pi-bash-fold/test
npm pack --workspace @narumitw/pi-bash-fold --dry-run
```

## 🔎 Keywords

Pi, Bash, command output, folding, transcript, TUI

## 📄 License

[MIT](./LICENSE)
