# Pi Debug

Use the project-local `pi_debug` tool to reproduce Pi TUI behavior with selected extensions from this checkout. It controls a separate Pi session, not the terminal you are typing in.

## Quick start

Use Linux with Bubblewrap (`bwrap`) and the Node.js version in [`.node-version`](../../../.node-version). From the repository root, install the workspace dependencies and build Pi TUI Kit:

```sh
npm install
npm run build --workspace @narumitw/pi-tui-kit
```

Start Pi in the trusted checkout, or run `/reload` in an existing session. Ask, for example:

> Use pi_debug with pi-notes. Open /notes, resize to 42 columns by 12 rows, check that the navigation hints fit, then stop.

Each line below is a separate tool call, not a shell command:

```jsonl
{"action":"start","extensions":["pi-notes"]}
{"action":"send","text":"/notes","keys":["Enter"],"waitFor":"Create a note"}
{"action":"resize","cols":42,"rows":12}
{"action":"screen"}
{"action":"send","keys":["Esc"]}
{"action":"send","text":"你好 👩‍💻","keys":["Enter"],"waitFor":"pending replies: 1"}
{"action":"reply","text":"**收到**","waitFor":"收到"}
{"action":"log"}
{"action":"stop"}
```

## Controls

- `start` defaults to an 80×24 fullscreen Pi session without workspace extensions. Set `tuiMode` to `regular` to test scrollback mode. Use unscoped names from `pi.extensions` in [package.json](../../../package.json), not paths. Pi loads their `src/index.ts` files. Stop and start again to change the selection.
- `send` types `text` first, then presses `keys` in order. It does not add Enter. `resize` requires both `cols` (1–240) and `rows` (1–100).
- `screen` returns the visible text, Pi status, one-based cursor column and row (or `hidden`), active TUI mode and pending mock request count. The screen follows fullscreen extensions such as `/btw` until they return control to Pi.
- `reply` supplies text to the oldest pending request to Pi's `faux` provider. It cannot answer an extension that creates its own provider. Press `Esc` to cancel a main chat request.
- On actions that return a screen, `waitFor` waits up to three seconds for a substring in the snapshot, including its header. A timeout returns the last screen as an error and leaves the session open.
- `log` returns the last 20 lifecycle events without prompt or reply text. Tool results are limited to 50 KiB or 2,000 lines.
- `stop` discards the session. Cancelling a tool call, navigating the outer session tree, reloading the outer extensions or shutting down Pi also stops it.

## Isolation and limits

Bubblewrap gives the child a temporary home, an empty `/project` and a separate network namespace with no external network access. It mounts the selected packages, Pi TUI Kit and workspace dependencies read-only. The child does not inherit your Pi settings, sessions or credentials. There is no unsandboxed fallback.

The driver uses Pi's `InteractiveMode` and a virtual terminal. Snapshots show Pi's rendered text, not physical terminal behavior, colors or inline images. The outer Pi session can send tool arguments and results to its provider. Never enter secrets.

## Verification

Run the focused checks from the repository root. The root test suite does not discover project-local extensions.

```sh
npx tsc -p .pi/extensions/pi-debug/tsconfig.json
npx biome check .pi/extensions/pi-debug --error-on-warnings
npx vitest run --config .pi/extensions/pi-debug/vitest.config.ts
```
