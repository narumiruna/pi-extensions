# ☕ pi-caffeinate — Keep Your Computer Awake While Pi Runs

[![npm](https://img.shields.io/npm/v/@narumitw/pi-caffeinate)](https://www.npmjs.com/package/@narumitw/pi-caffeinate) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Prevent system or display sleep while Pi is running an agent task, then release the inhibitor when the run ends.

## ✨ Features

- Choose whether to keep just the system awake or the display as well on macOS, Windows, WSL, and Linux.
- Supply a custom inhibitor if the built-in options don't suit your system.

## 📦 Install

```bash
pi install npm:@narumitw/pi-caffeinate
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-caffeinate
```

Try this package locally from the repository root:

```bash
npm --workspace @narumitw/pi-caffeinate run build
pi -e ./packages/pi-caffeinate
```

Pi extensions run with the Pi process's user permissions, so install only trusted packages.

## 🚀 Quick start

Run `/caffeinate` to choose a mode or `/caffeinate status` to check it.
Use `/caffeinate sleep` to let the screen go dark during a long task and `/caffeinate display` to keep it awake.

On Linux, check any partial activation warning. Some desktops need the D-Bus ScreenSaver service to prevent blanking, and D-Bus alone may not prevent system suspend.

## ⚙️ Settings

To suppress routine notifications and the status item, edit `${PI_CODING_AGENT_DIR:-~/.pi/agent}/pi-caffeinate.json`:

```json
{
  "mode": "display",
  "quiet": true
}
```

After editing the file in a running session, run `/reload` before using mode commands.

If you still use `pi-caffeinate-settings.json`, rename it to `pi-caffeinate.json` unless the new file already exists.
The legacy filename is deprecated and will be removed in a future major release.

### Environment variables

Disable the extension:

```bash
PI_CAFFEINATE_DISABLED=1 pi
```

To override the saved mode, supply an executable and its arguments without relying on shell expansion:

```bash
PI_CAFFEINATE_COMMAND='systemd-inhibit --what=idle:sleep --why="pi running" --mode=block sleep infinity' pi
```

Deprecated: `PI_CAFFEINATE_ICON` still works for now.
If you use `@narumitw/pi-statusline`, move the icon to `${PI_CODING_AGENT_DIR:-~/.pi/agent}/pi-statusline.json`:

```json
{
  "extensionStatusIcons": {
    "caffeinate": "☕️"
  }
}
```

Without `@narumitw/pi-statusline`, keep using `PI_CAFFEINATE_ICON` during the compatibility window.

## 🔎 Keywords

Pi extension, Pi coding agent, caffeinate, prevent sleep, keep awake, sleep inhibitor, AI agent automation, long-running coding task, TypeScript Pi package.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
