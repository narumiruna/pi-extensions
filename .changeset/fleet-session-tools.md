---
"@narumitw/pi-fleet": minor
---

Replace `session_spawn` with `fleet_new` and `session_bus` with `fleet_list` and `fleet_send`. Use `sessionId` instead of `targetSessionId`, omit `action`, and pass `replyTo` for replies. Rename the opt-in `pi_fleet_debug` tool to `fleet_debug`. Update tool allowlists and codemode calls.

Use `fleet_wait` to wait for a peer to become idle and `fleet_kill` to request shutdown of a direct child. Upgrade and reload all peers together: the new tools use socket protocol version 3, which rejects earlier versions. Close children before upgrading from or rolling back to version 2. Relaunch them on version 3 to enable parent shutdown control.
