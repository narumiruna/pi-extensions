# 🧰 pi-tool — Browse Pi Tools and Track Active Tools

[![npm](https://img.shields.io/npm/v/@narumitw/pi-tool)](https://www.npmjs.com/package/@narumitw/pi-tool) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Pi Tool lets you browse every tool configured in the current Pi session and optionally show active tool names above the editor.

## ✨ Features

- Check where a tool comes from and inspect its parameters and prompt guidance without enabling or running it.
- Use the catalog to see which tools are active. The widget shows counts by extension, not which individual extension tools a script can call.

## 📦 Install

Install persistently from npm:

```bash
pi install npm:@narumitw/pi-tool
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-tool
```

Build and try this package from a local checkout:

```bash
npm --workspace @narumitw/pi-tool run build
pi -e ./packages/pi-tool
```

Extensions run with the same permissions as Pi, so install only packages from sources you trust.

## 🚀 Quick start

In TUI or RPC mode, run:

```text
/tool
```

- Choose **Browse tools** to search the catalog and inspect a tool.
- Choose **Active tool status** to turn the widget on or off.

In the TUI, press Space in a tool's details to search for literal text. Use Back to return to your catalog search.

## ⚙️ Settings

To enable the widget manually, edit `pi-tool.json` in your Pi agent directory (normally `~/.pi/agent/`):

```json
{
  "activeToolStatus": true
}
```

Run `/reload` after editing. Avoid changing the setting from multiple Pi processes at once.

## ℹ️ Active-tool widget

In fullscreen TUI mode, click **Active tools** to collapse or expand the widget, or run `/tool` to expand it from the keyboard. Collapsing the widget does not change tool availability.

See the [widget design decision](https://github.com/narumiruna/pi-extensions/blob/main/docs/adr/0007-pi-tool-available-tools-widget.md) for the rationale.

## 🔒 Security and privacy

Tool metadata can include local paths and prompt text, so review the screen before sharing terminal output.

## 🚧 Limitations

**None in the current system prompt** does not mean that an inactive tool has no configured snippet. Pi does not expose that snippet through its public tool metadata.

## 🔎 Keywords

Pi extension, Pi coding agent, tool browser, active tools, tool status, tool catalog, tool schema, TypeScript Pi package.

## 📄 License

[MIT](./LICENSE)
