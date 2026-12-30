# Pi Debug

Use `tools.pi_debug()` in a codemode script to test Pi TUI behavior with extensions from this checkout. It controls a separate Pi session, not the terminal you are typing in.

## Quick start

Use Linux with Bubblewrap (`bwrap`) and the Node.js version in [`.node-version`](../../../.node-version). From the repository root, install the workspace dependencies and build Pi TUI Kit:

```sh
npm install
npm run build --workspace @narumitw/pi-tui-kit
```

Start Pi in the trusted checkout with `pi --tools +codemode`. If codemode is already active, run `/reload` to pick up extension changes. `pi_debug` uses `exposure: "codemode"`: Pi does not declare it as a separate model tool unless you explicitly activate it. The extension does not enable codemode or change your settings.

Ask Pi to run this codemode script. Await each action in order. After `start` succeeds, use `finally` to release the terminal even if a later step fails.

```js
await tools.pi_debug({ action: "start", extensions: ["pi-notes"] })
try {
  await tools.pi_debug({ action: "send", text: "/notes", keys: ["Enter"], waitFor: "Create a note" })
  await tools.pi_debug({ action: "resize", cols: 42, rows: 12 })
  const screen = await tools.pi_debug({ action: "screen" })
  if (screen.kind !== "screen") throw new Error("Pi exited")
  return { cols: screen.cols, rows: screen.rows, hasNotes: screen.text.includes("Pi Notes") }
} finally {
  await tools.pi_debug({ action: "stop" })
}
```

The script returns `{"cols":42,"rows":12,"hasNotes":true}` instead of all intermediate screens.

## Results

Use `await api("pi_debug")` in codemode to inspect the signature. Successful calls now return objects instead of strings. Check `kind` before reading screen fields.

| `kind` | Data |
| --- | --- |
| `screen` | `cols`, `rows`, `status`, `tuiMode`, `pendingReplies`, `cursor`, `text`, `truncated`. The cursor is a one-based `{ col, row }` or `null` when hidden. `text` contains the visible rows without the status header. |
| `log` | `events`, an array of up to 20 lifecycle events without prompt or reply text. |
| `stopped` | `stop` completed. |
| `exited` | Pi exited normally during an action. Start a new session to continue. |

In existing scripts, replace `screen.includes("Pi Notes")` with `screen.text.includes("Pi Notes")`. Test `screen.status === "idle"` or `screen.pendingReplies === 1` instead of parsing the header. Direct calls still show the original text and header.

## Controls

- `start` defaults to an 80×24 fullscreen Pi session without workspace extensions. Set `tuiMode` to `regular` to test scrollback mode. Use unscoped names from `pi.extensions` in [package.json](../../../package.json), not paths. Pi loads their `src/index.ts` files. Stop and start again to change the selection.
- `send` types `text` first, then presses `keys` in order. It does not add Enter. `resize` requires both `cols` (1–240) and `rows` (1–100).
- `screen` follows fullscreen extensions such as `/btw` until they return control to Pi. `tuiMode` reports the current renderer, not necessarily the startup mode.
- `reply` supplies text to the oldest pending request to Pi's `faux` provider. It cannot answer an extension that creates its own provider. Press `Esc` to cancel a main chat request.
- On actions that return a screen, `waitFor` waits up to three seconds for a substring in the snapshot, including its header. Failed calls reject in codemode. A timeout includes the last screen in the error and leaves the session open.
- Results are limited to 50 KiB or 2,000 lines. If `truncated` is `true`, resize to a smaller screen and check again.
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
