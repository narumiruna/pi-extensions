# 🚀 Pi Fleet — Launch and Connect Local Pi Sessions

[![npm](https://img.shields.io/npm/v/@narumitw/pi-fleet)](https://www.npmjs.com/package/@narumitw/pi-fleet) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Launch another Pi process in a terminal split or a detached zmx session, or connect trusted local Pi sessions.

## ✨ Features

- Start a child session with your working directory, model, thinking level, and an optional first task.
- Invite other sessions running under the same OS user to a private group.
- Send a notification without starting a model turn, or request one turn with the recipient's permission.
- Wait for a peer to become idle or stop a child session you started.

## 📦 Install

Install persistently:

```bash
pi install npm:@narumitw/pi-fleet
```

Try the published package without a permanent install:

```bash
pi -e npm:@narumitw/pi-fleet
```

Build and load the extension from a local checkout:

```bash
npm --workspace @narumitw/pi-fleet run build
pi --no-extensions --no-skills --no-session -e ./packages/pi-fleet
```

Install Pi Fleet persistently to test launch and automatic group membership because the child does not inherit the parent's temporary `-e` argument.

Pi extensions execute with your user permissions.
Review extension source before installing it.

## 🚀 Quick start

In TUI or RPC mode, run `/fleet`, choose **New Pi session…**, select a direction if prompted, and optionally enter a first task. [zmx](#zmx) starts a detached session instead of a split.
To connect an existing session, run `/fleet <pifleet:v1:invite>` there and review the join confirmation.

In the TUI, **Optional first task** and **Message** accept multiple lines (up to 16 KiB in UTF-8). Use **Shift+Enter** or **Ctrl+J** for a new line. **Ctrl+G** opens your external editor. Returning only updates the draft. Press **Enter** to submit, or **Esc** or **Ctrl+C** to cancel. Submit an empty first task for an idle session. A blank message is never sent. RPC keeps its single input dialog.

Use an external editor command that waits until you finish editing. The dialog reads and removes the temporary file when the command exits.

Review [Security and privacy](#-security-and-privacy) before enabling incoming requests. Trusted invite holders can start paid model turns that may edit the same workspace concurrently.

## 🧭 Launch flow

Use **Settings** to pin a terminal backend or change final launch confirmation.
The first task waits for the child to authenticate. A split or a successful zmx submission alone does not establish readiness.
If you cancel **Launching** after submission, Fleet warns you to check the split or zmx session before retrying. If the launch already succeeded, Fleet reports success and closes the menu. Canceling the wait does not stop the child or retract a first task it already received.

If the parent uses a non-default Pi profile, the child reads settings and credentials from the same directory.
Do not assume other parent flags carry over.

If the terminal may have launched Pi but the child does not become ready, Pi Fleet reports a partial launch.
It leaves the split or detached session open for inspection.
If the child connects later, use `fleet_list` to find its session ID.
If `truncated` is true and the child is missing, open `/fleet` → **Sessions** in the TUI. Select the child and read **Session** in its details.
The launching session can still use `fleet_kill` in the same group.

## 🛠️ Tools

### `fleet_new`

Use `fleet_new` in TUI or RPC mode so Pi can ask for launch confirmation.
For example, `{ "terminal": "ghostty", "direction": "down", "task": "Review the staged changes" }` pins Ghostty for this launch only.

The result includes the child's `sessionId` and whether it accepted the first task (`kickoffAccepted`).
Ghostty results retain `ghosttyVersion` for compatibility.

### `fleet_list`

Call `fleet_list` with `{}` to find live peers in the current group.
Each peer reports its `sessionId`, whether it is idle (`idle`), and whether it allows incoming requests (`acceptsRequests`).

### `fleet_send`

Pass `sessionId` and `message`. Choose a `mode`:

- `notify` (default): deliver a message without starting a model turn.
- `request`: start a model turn if the recipient allows requests. New sessions block requests by default.
- `reply`: include the original message ID as `replyTo`. A reply does not start a model turn. If you supply `replyTo` without a mode, Fleet selects `reply`.

An acknowledgement means the recipient extension accepted or deduplicated the message, not that the remote agent completed the work.

### `fleet_wait`

Pass `sessionId` to wait until the peer is idle with no queued messages. If it is already idle, the call returns immediately.
The optional `timeoutMs` defaults to 300,000 (five minutes) and accepts integers from 1 to 3,600,000.
If the peer rate-limits a status check, Fleet retries after the requested delay. The delay counts toward the original timeout.
A timeout or loss of the peer connection is an error. Cancelling the wait does not cancel the peer's work.

Pi can drop deferred requests if a turn fails to start. If Pi returns to idle during preparation, Fleet clears the dropped requests.
If Pi gives no startup signal, Fleet stops counting unstarted requests after two minutes of otherwise idle time. A slow extension can still start work later.
Idle does not mean the task succeeded. Check the reply or the work itself.
For example, in codemode:

```js
const child = await tools.fleet_new({ task: "Review the staged changes and reply with findings." });
await tools.fleet_wait({ sessionId: child.sessionId });
```

### `fleet_kill`

Pass `sessionId` to request shutdown of a direct child you launched in this group.
The child cancels active work and asks Pi to shut down. The result confirms the request, not process exit or terminal pane closure.
A group invite does not grant shutdown permission. Leaving the group or switching sessions drops this permission, even if you rejoin.
If the child cannot accept shutdown during a reload, wait for it to rejoin and retry.
For a late child, Fleet remembers the session ID after discovery. If Fleet must look it up and the child rate-limits the lookup, Fleet retries once after a delay of up to one minute.

When upgrading from socket protocol v2 or rolling back to v2, close affected children before the change.
A v2 reload cannot preserve v3 launch credentials. To restore `fleet_kill` control, launch new children with `fleet_new` after all sessions run v3.

### `fleet_debug`

Start or reload a TUI or RPC session with [Debug mode](#debug-mode) on and allow the tool in Pi's tool list.
In codemode, call `tools.fleet_debug({})` to check the configured backend, or pass a specific backend such as `{ "terminal": "rex" }`.

The check does not contact Fleet peers, open a split, or create a zmx session. Ghostty Automation is deliberately left unchecked to avoid a macOS permission prompt.
A passed check does not guarantee a successful launch or child readiness. Use `fleet_list` for a live peer list.

## 🖥️ Terminal backends

Automatic detection checks tmux, Zellij, Herdr, Rex, Ghostty, then zmx. In nested terminals, it can select an outer multiplexer instead of the visible inner pane.
Pin the intended backend in **Settings**. Pi Fleet does not try another backend after a failure.

### tmux

The tmux backend requires:

- tmux 3.2 or newer, including development builds such as `next-3.9`.
- Pi running inside the target tmux pane with `TMUX` and `TMUX_PANE` available.

### Ghostty

Ghostty requires:

- macOS.
- Ghostty 1.3 or newer.
- Pi running in the currently focused Ghostty terminal.
- macOS Automation permission for the process hosting Pi to control Ghostty.

The first automatically selected or pinned Ghostty launch may trigger a macOS Automation permission prompt during availability checking.
If permission is denied, enable it in **System Settings → Privacy & Security → Automation** and retry.

### Zellij

Zellij requires:

- Zellij 0.44 or newer.
- Pi running inside the target Zellij pane with `ZELLIJ` and `ZELLIJ_PANE_ID` available.

### Herdr

Herdr requires:

- Herdr 0.9.5 or newer.
- Pi running inside the target Herdr pane with `HERDR_ENV=1` and `HERDR_PANE_ID` available.

For Zellij and Herdr, a failed left or up placement can leave a running pane. Inspect it before retrying.
Herdr acknowledges command submission, not execution.

### Rex

Rex requires:

- [Superlogical Rex](https://www.superlogical.com/rex/docs) stable 1.0.1 or newer on macOS or Linux.
- Pi running in a Rex pane with `REX_BLOCK` and `REX_BIN_DIR` available. Pi Fleet runs `REX_BIN_DIR/rex` directly to avoid other programs named `rex` on `PATH`.
- A Rex server on the same host, reachable on a Unix socket as the same user. Pi Fleet does not start a server or use a remote connection. `REX_SESSION` and `REX_SERVER` are not required.

Rex leaves the block open after the child exits; inspect or close it manually.

See the [Rex smoke test](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-fleet/test/rex-smoke.md) for headless and macOS checks.

### zmx

Use zmx 1.0.2 or newer on the same host, with `zmx` on `PATH` and a working PTY.
Choose **Settings → Default terminal → zmx** or pass `{ "terminal": "zmx" }` to `fleet_new`. Neither requires the parent to run in zmx.
**Automatic** selects zmx only when `ZMX_SESSION` is set and no split backend matches. Omit `direction`; zmx does not create panes.

Pi Fleet starts a new detached session in the requested working directory. The Pi display name is independent of the random zmx name.
Use the returned `sessionId` for Fleet tools. To see the child, use the **Attach** command shown by `/fleet` or `fleet_new` in an interactive terminal on the same host with the same socket directory:

```sh
zmx list --short
# Replace the example with the listed terminalId.
zmx attach pifleet-0123456789abcdef01234567
```

- Check the exact name first, especially after cancellation or a partial launch. **Attaching to a missing name creates a new session.** Do not retry a task until you check whether the child received it.
- If you set `ZMX_DIR`, use an absolute path. Keep it short enough for the Unix socket and session name. A nonempty `ZMX_SESSION_PREFIX` can contain up to 32 ASCII letters, digits, periods, underscores or hyphens, but cannot start with a hyphen. The returned `terminalId` already includes the prefix. Use the supplied `env -u ZMX_SESSION_PREFIX zmx attach …` command to avoid adding it twice.
- Press `Ctrl+\` (the default zmx shortcut) to detach without stopping Pi. `fleet_wait` checks Pi's idle state, not the shell's exit status. `fleet_kill` requests shutdown of the child Pi only. A shell can remain after Pi exits; Fleet never runs `zmx kill`.
- Before downgrading to a version without zmx support, change **Default terminal** to **Automatic** or a supported backend.

See the [Linux zmx smoke test](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-fleet/test/zmx-smoke.md).

## ⚙️ Settings

Open `/fleet` and choose **Settings**.
If a large extension set or a busy machine slows Pi startup, raise `launchTimeoutMs` in the user settings file (normally `~/.pi/agent/pi-fleet.json`) to give the child more time to authenticate.

Separate Pi processes do not share a settings lock, so do not edit this file concurrently from multiple sessions.
Run `/reload` in other sessions to pick up changes.

A quick `/reload` can preserve membership in the same session. After `/new` or `/resume`, join again with an invite.
If you leave the group while Fleet prepares a launcher, Fleet cancels that launch. Rejoining does not resume it.
If the terminal already received the launch command, check for the child before you retry.

### Debug mode

In `/fleet` → **Settings**, turn on **Debug mode**, then run `/reload` or start a new Pi session.

Read the private log (normally `~/.pi/agent/pi-fleet.log`) as one JSON object per line. Skip blank lines and incomplete records.
For example, `"outcome":"partial"` with `"reason":"readiness_timeout"` means the split opened but the child did not report readiness in time.
If the log or its directory fails privacy checks, Pi Fleet warns and continues without logging.

To stop logging, turn **Debug mode** off and reload or close every session that has it enabled. Pi Fleet does not rotate or delete the log. After all writers stop, you can remove or archive it.

## 🔒 Security and privacy

- Pi Fleet requires local POSIX Unix sockets. The private runtime directory is the portable access boundary; socket and manifest permissions provide additional protection where supported.
- The shared group MAC proves possession of the bearer invite, not an individual identity. A trusted invite holder can claim another session ID. Treat session and endpoint labels as collaboration hints, not proof of identity.
- A copied invite remains reusable. Start a new group to rotate access. The `pifleet:v1` prefix versions the invite separately from the socket protocol. Socket protocol version 3 rejects earlier manifests and frames. Upgrade and reload all collaborating sessions together.
- Each launch has a separate shutdown key. Fleet uses it to authenticate shutdown requests and responses. It never sends a process signal to a peer-reported PID.
- Launch variables are for the child only, not supported settings overrides. For Zellij, Herdr, Rex, and zmx, they briefly exist in a private self-deleting launcher. Later Pi processes in the Herdr pane do not automatically rejoin. Rex does not receive secrets through `--env`, which it can save with the terminal.
- zmx can send a command to an existing shell. Fleet generates a random name and checks the session list before submission. These steps are not atomic. The zmx command contains the private launcher path, not the invite, shutdown key, or first task. As with any terminal, visible Pi output can remain in scrollback.
- A same-user process or another privileged Pi extension is outside the security boundary and may inspect process arguments, private runtime files, memory, or environment. Pi Fleet separates groups but does not sandbox them from the operating-system user.

There is no offline mailbox, delivery receipt, global ordering, or exactly-once guarantee.
Empty private group directories may remain to avoid cross-process startup races.

## 🧩 Maintaining Pi Fleet

Start in the directory for the part of Fleet you need to change. Paths below are relative to `src/`.

| Directory | Where to look |
| --- | --- |
| `sessions/` | `controller.ts` connects Pi events to the current session. `SessionScope` cancels operations and waits for cleanup. See `reload-handoff.ts` for transfers within the same session. |
| `children/` | `LaunchOperation` in `launch.ts` manages the temporary launcher and distinguishes an unsubmitted command from a possible partial launch. See `readiness.ts` for the wait and `registry.ts` for pending and ready children. |
| `groups/` | `GroupMembership` in `membership.ts` serializes group changes and checks which direct children you can shut down. It stops the transport and releases the group secret on leave. Only the launch that created an unused group can roll it back. |
| `messages/` | `MessagingService` in `delivery.ts` sends and receives messages and reports when the session is idle. `renderer.ts` controls how Pi displays messages. |
| `terminals/` | `registry.ts` declares backend capabilities and detection priority. `factory.ts` loads the adapters on first use. |
| `peers/` | `FleetTransport` in `transport.ts` coordinates the socket server, client, and peer discovery. Use `protocol/index.ts` for wire data, invites, and validation. |
| `pi/` | `register.ts` registers the extension. The menu and tools share the operations assembled in `create-session.ts`. See `settings.ts` for preferences. |
| `diagnostics/` | `log-fields.ts` defines what Fleet can record. `debug-log.ts` writes the log. |

Keep interfaces near the code they describe. For example, session operations can use `pi/host-types.ts` but must not import the Pi SDK implementation in `pi/host.ts`.

To add a built-in backend that uses an existing launch mode:

1. Declare the ID, detection priority, and capabilities in `src/terminals/registry.ts`. Keep the declaration free of adapter imports.
2. Implement the terminal port and launch error in `src/terminals/<id>.ts`. Register both in `src/terminals/factory.ts`, which loads on the first launch or diagnostic check.
3. Add adapter tests and update the registry cases in `test/terminal.test.ts`. Do not add backend branches to the controller, menu, tools, or protocol.

From the repository root, run `npm run check --workspace @narumitw/pi-fleet` and `npx vitest run packages/pi-fleet/test`.
When you add a source file, assign its role in `test/architecture.test.ts`. The test derives adapter roles from the terminal registry. It checks import direction, cycles, and backend isolation. The build rejects adapters or the menu in the initial load.

## 🔎 Keywords

Pi extension, Pi Fleet, Pi sessions, tmux split, Ghostty split, Zellij pane, Rex pane, zmx session, local agents, agent communication, Unix socket, TypeScript.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
