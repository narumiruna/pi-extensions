# 🚀 Pi Fleet — Launch and Connect Local Pi Sessions

[![npm](https://img.shields.io/npm/v/@narumitw/pi-fleet)](https://www.npmjs.com/package/@narumitw/pi-fleet) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Launch another Pi process in a terminal split without replacing the current session, or connect trusted local Pi sessions.

## ✨ Features

- Start a child session with your working directory, model, thinking level, and an optional first task.
- Invite other sessions running under the same OS user to a private group.
- Join public channels in your Fleet group. Use one channel per Git repository, `#general`, or direct messages.
- Send a notification without starting a model turn, or request one turn with the recipient's permission.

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

Install Pi Fleet persistently to test split-and-auto-join because the child does not inherit the parent's temporary `-e` argument.

Pi extensions execute with your user permissions.
Review extension source before installing it.

## 🚀 Quick start

In TUI or RPC mode, run `/fleet`, choose **New Pi session…**, select a split direction, and optionally enter a first task.
To connect an existing session, run `/fleet <pifleet:v1:invite>` there and review the join confirmation.

Review [Security and privacy](#-security-and-privacy) before enabling incoming requests. Trusted invite holders can start paid model turns that may edit the same workspace concurrently.

## 💬 Public channels and direct messages

Join a local Fleet group first. In the TUI, open `/fleet channels` or choose **Channels & DMs** in `/fleet`.
The left column lists joined channels, other public channels, and online sessions. The right column shows recent messages.
Narrow terminals show the selected conversation without the sidebar.

- Use **↑/↓** to select a channel or DM. **Enter** joins a public channel or opens the message input. Press **Enter** again to send.
- **Space** leaves or rejoins a channel. **PgUp/PgDn** scroll the conversation. **r** refreshes peers, subscriptions, and previews.
- **Esc** returns to the list or closes the view. New messages for subscribed channels appear without a refresh.

Every session starts in `#general` and its repository channel when Git can identify the repository.
Monorepo subdirectories and linked worktrees share a channel. Separate clones have different channels, even if the directories have the same name.
Use the full ID when names collide. Outside Git, only `#general` is automatic.
Any member can preview, join, or leave any channel in that Fleet group. No session owns a channel.
A quick reload preserves subscriptions with group membership. Leaving the group discards them.

Posting notifies the other online subscribers. Only subscribers can post. An accepted notification enters the recipient's Pi transcript and model context without starting a model turn.
A preview does not deliver old messages to the agent. The view keeps the last 100 local messages in memory and merges a limited preview of recent public posts from online authors (up to 8 KiB per author).
DMs are never included in public previews. The view resets on reload or disconnect; this does not delete messages already delivered to Pi.
There is no shared archive or offline delivery. Older sessions without channel support can still exchange DMs.

## 🧭 Launch flow

Use **Settings** to pin a terminal backend or change final launch confirmation.
The first task waits for the child to authenticate, not just for the split to appear.

If the parent uses a non-default Pi profile, the child reads settings and credentials from the same directory.
Do not assume other parent flags carry over.

If the terminal creates a split but the child does not become ready, Pi Fleet reports a partial launch.
It leaves the visible split open instead of closing a potentially useful pane.

## 🛠️ Tools

### `session_spawn`

Use `session_spawn` in TUI or RPC mode so Pi can ask for launch confirmation.
For example, `{ "terminal": "ghostty", "direction": "down", "task": "Review the staged changes" }` pins Ghostty for this launch only.

Ghostty results retain `ghosttyVersion` for compatibility.

### `session_bus`

Use `list` to find a live peer, then `send` a notification or a permitted `request`.
To reply without starting another automatic turn, use `reply` with the original message ID as `replyTo`.

For channels, use these `session_bus` arguments in TUI or RPC mode. Replace `#web` with a channel name or ID returned by `channels`:

```json
{"action":"channels"}
```

```json
{"action":"read","channel":"#web"}
```

```json
{"action":"join","channel":"#web"}
```

```json
{"action":"post","channel":"#web","message":"The installation example is ready."}
```

```json
{"action":"leave","channel":"#web"}
```

`leave` only unsubscribes from that channel. Channel posts cannot request a model turn.
Check the accepted and unconfirmed counts before retrying. A post can have zero recipients.

An accepted acknowledgement means the recipient extension accepted or deduplicated the message, not that the remote agent completed the work.
If the recipient is busy or rate-limited, wait before retrying.

### `pi_fleet_debug`

Start or reload a TUI or RPC session with [Debug mode](#debug-mode) on and allow the tool in Pi's tool list.
In codemode, call `tools.pi_fleet_debug({})` to check the configured backend, or pass a specific backend such as `{ "terminal": "rex" }`.

The check does not contact Fleet peers or open a split. Ghostty Automation is deliberately left unchecked to avoid a macOS permission prompt.
A passed check does not guarantee split creation or child readiness. Use `session_bus list` for a live peer list.

## 🖥️ Terminal backends

In nested terminals, automatic detection can select an outer multiplexer instead of the visible inner pane.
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

## ⚙️ Settings

Open `/fleet` and choose **Settings**.
If a large extension set or a busy machine slows Pi startup, raise `launchTimeoutMs` in the user settings file (normally `~/.pi/agent/pi-fleet.json`) to give the child more time to authenticate.

Separate Pi processes do not share a settings lock, so do not edit this file concurrently from multiple sessions.
Run `/reload` in other sessions to pick up changes.

A quick `/reload` can preserve membership in the same session. After `/new` or `/resume`, join again with an invite.

### Debug mode

In `/fleet` → **Settings**, turn on **Debug mode**, then run `/reload` or start a new Pi session.

Read the private log (normally `~/.pi/agent/pi-fleet.log`) as one JSON object per line. Skip blank lines and incomplete records.
For example, `"outcome":"partial"` with `"reason":"readiness_timeout"` means the split opened but the child did not report readiness in time.
If the log or its directory fails privacy checks, Pi Fleet warns and continues without logging.

To stop logging, turn **Debug mode** off and reload or close every session that has it enabled. Pi Fleet does not rotate or delete the log. After all writers stop, you can remove or archive it.

## 🔒 Security and privacy

- Pi Fleet requires local POSIX Unix sockets. The private runtime directory is the portable access boundary; socket and manifest permissions provide additional protection where supported.
- The shared group MAC proves possession of the bearer invite, not an individual identity. A trusted invite holder can claim another session ID. Treat session and endpoint labels as collaboration hints, not proof of identity.
- A copied invite remains reusable. Start a new group to rotate access. The `pifleet:v1` prefix versions the invite separately from the socket protocol. Version 2 rejects version-1 manifests and frames.
- Launch variables are for the child only, not supported settings overrides. For Zellij, Herdr, and Rex, they briefly exist in a private self-deleting launcher. Later Pi processes in the Herdr pane do not automatically rejoin. Rex does not receive secrets through `--env`, which it can save with the terminal.
- A same-user process or another privileged Pi extension is outside the security boundary and may inspect process arguments, private runtime files, memory, or environment. Pi Fleet separates groups but does not sandbox them from the operating-system user.

There is no offline mailbox, delivery receipt, global ordering, or exactly-once guarantee.
Empty private group directories may remain to avoid cross-process startup races.

## 🔎 Keywords

Pi extension, Pi Fleet, Pi sessions, tmux split, Ghostty split, Zellij pane, Rex pane, local agents, agent communication, Unix socket, TypeScript.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
