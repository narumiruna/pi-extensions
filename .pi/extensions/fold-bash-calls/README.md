# Fold Bash Calls

This project-local Pi extension puts `!` and `!!` commands in the scrolling transcript, even while the assistant is replying. After compaction, pending commands appear below the summary and keep their expanded or collapsed state.

A collapsed command shows a single summary line between two full-width horizontal rules. Running, failed, cancelled, and truncated commands show their status on that line.

## Quick start

In a trusted checkout, run `/reload` in Pi, then enter `!pwd`. In fullscreen mode, click **▸** to expand just that command or **▾** to collapse it. Regular mode leaves mouse input to the terminal.

In either mode, press **Ctrl+O** to expand all results and press it again to collapse them. The shortcut stays visible in both states: `ctrl+o to expand` or `ctrl+o to collapse`. This uses Pi's **Expand tools** action (`app.tools.expand`), so it follows your keybinding and toggles tool results at the same time.

Pi still runs the commands and saves their results. `!` includes output in model context; `!!` excludes it. Folding does not change that choice. Expanded rows use Pi's normal output limits. The extension does not change the agent's `bash` tool.

Pi has no custom renderer for manual Bash commands. The extension adapts the current session's chat and pending-message containers. If it cannot recognize the layout, it warns you and leaves the native display in place.

## Verification

From the repository root with dependencies installed:

```sh
npm run build --workspace @narumitw/pi-tui-kit
npm exec -- tsc -p .pi/extensions/fold-bash-calls/tsconfig.json
PI_EXTENSIONS_TEST_DIRECTORY=.pi/extensions/fold-bash-calls npm exec -- vitest run
```
