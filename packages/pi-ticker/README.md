# 📈 pi-ticker — Show Market Quotes Above Pi's Editor

[![npm](https://img.shields.io/npm/v/@narumitw/pi-ticker)](https://www.npmjs.com/package/@narumitw/pi-ticker) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Pi Ticker shows configurable Yahoo Finance quotes in a width-aware widget above Pi's editor.

## ✨ Features

- Build a watchlist in Pi's terminal interface (TUI) or through RPC.
- Track prices and daily changes without leaving the editor.

## 📦 Install

Install from npm:

```bash
pi install npm:@narumitw/pi-ticker
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-ticker
```

Build and load this package from a local checkout:

```bash
npm --workspace @narumitw/pi-ticker run build
pi --no-extensions -e ./packages/pi-ticker
```

Extensions run with Pi's permissions, so install only trusted packages.

## 🚀 Quick start

Open the ticker manager in TUI mode:

```text
/ticker
```

Choose **Add custom ticker…** and enter a Yahoo Finance symbol such as `MSFT`, `SPY`, or `BTC-USD`.
In fullscreen TUI mode, click **Ticker** to collapse it. To stop quote requests, disable the widget instead.

## 🧭 Ticker manager

To reorder a ticker in the TUI, clear the search field and use `Shift+Up` or `Shift+Down` unless another binding takes precedence.
In RPC mode, use the reorder dialogs.
See the [menu design decision](https://github.com/narumiruna/pi-extensions/blob/main/docs/adr/0006-pi-ticker-mode-specific-reorder.md) for why the two modes use separate controls.

**Warning:** `/ticker <SYMBOL ...>` replaces the entire watchlist. Use **Add custom ticker…** to keep the other symbols.

## 🔄 Quote refreshes

On macOS and Linux, Pi processes running as the same user with the same Pi agent directory can share quotes.
On other platforms, including Windows, each process fetches its own quotes.

Each widget keeps its own watchlist and display order. If two widgets request the same symbol at once,
one process fetches it for both. Automatic refreshes can reuse the result for 30 seconds from when it was fetched.

In TUI or RPC mode, use `/ticker refresh` or **Refresh now** to bypass cached results.
A manual refresh can still join a request already in progress. If the process sharing quotes exits,
another process can take over on the next request. If the process stops responding after it connects,
Pi waits up to 8 seconds in total before it tries Yahoo Finance directly within the same 10-second timeout.
If a shared request times out, a waiting process can use its remaining time to fetch directly.
Pi does not retry a reported Yahoo Finance error.

## ⚙️ Settings

To share a watchlist across projects, edit `pi-ticker.json` in your Pi agent directory (normally `~/.pi/agent/`):

```json
{
  "symbols": ["NVDA", "BTC-USD", "ETH-USD"],
  "widgetEnabled": true
}
```

Run `/reload` after editing. Avoid editing the watchlist in multiple Pi processes at once.

## 🔒 Security and privacy

Yahoo Finance can see the requested symbols and your host's network address.

Quote data stays in memory. Local sharing uses a Unix socket in a private directory under `/tmp`
and a temporary Chord lock. If Pi cannot verify the directory owner or permissions, it fetches directly.

Only share an OS account with programs you trust. Other programs running as your user can supply
prices to the widget or ask Pi to fetch symbols outside your watchlist. These requests can count
toward Yahoo Finance rate limits. Sharing does not coordinate edits to `pi-ticker.json`.

## 🚧 Limitations

- Yahoo Finance is an unofficial dependency and may rate-limit, delay, change, or remove the endpoint.
- Quotes may be delayed and are not suitable for trading decisions.

## 🔎 Keywords

Pi extension, market quotes, stock ticker, Yahoo Finance, editor widget, terminal UI, TypeScript.

## 📄 License

[MIT](./LICENSE)
