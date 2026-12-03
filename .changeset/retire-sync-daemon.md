---
"@narumitw/pi-sync": major
---

**Breaking:** Pi Sync runs in Pi's process. The package no longer includes a daemon, IPC API, or daemon CLI. `/sync daemon` only shows retirement guidance.

Before upgrading, close old Pi processes and use the compatible legacy CLI to drain and stop the old daemon. Verify that its owner process has exited before using the same agent directory with this release. See [the cutover guide](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/daemon-retirement.md). Pi Sync does not stop or replace the old owner for you.

Settings, snapshots, backups, and recovery journals retain their formats and locations. Startup and shutdown transfers retain their existing opt-ins in TUI and RPC. Print and JSON modes do not transfer. Use **/sync → Settings** for settings changes; the bundled configuration skill provides guidance but no longer writes settings.
