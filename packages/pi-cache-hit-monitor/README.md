# 📈 pi-cache-hit-monitor — Inspect Prompt Cache Reuse in Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-cache-hit-monitor)](https://www.npmjs.com/package/@narumitw/pi-cache-hit-monitor) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Show live prompt-cache reuse, token, and estimated cost diagnostics above Pi's editor without changing model-visible context.

## ✨ Features

- Compare successive requests to spot drops in cache reuse.
- Check the active branch's overall hit rate and estimated savings.

## 📦 Install

Install the extension permanently:

```bash
pi install npm:@narumitw/pi-cache-hit-monitor
```

Try it without installing permanently:

```bash
pi -e npm:@narumitw/pi-cache-hit-monitor
```

From the repository root, try this package without a build:

```bash
pi -e ./packages/pi-cache-hit-monitor
```

Pi extensions run with the Pi process's user permissions, so install only trusted packages.
The monitor uses Pi's session data without making its own network requests or reading or writing files.

## 🚀 Quick start

Run `/cache-hit-monitor` in TUI or RPC mode to show the widget.
Run the same command again to hide it.
In fullscreen TUI mode, click anywhere in **Cache hit monitor** to collapse or expand it without moving keyboard focus.
To expand it with the keyboard, hide it and show it again with `/cache-hit-monitor`.

## 📊 Interpreting the metrics

Compaction and branch summaries change the prompt prefix. Compare requests within each interval, not across those boundaries.

- **re-billed** estimates missed reuse: `max(0, min(previous prompt tokens, current prompt tokens) − current cache-read tokens)`.
- **miss premium** estimates the extra cost: `re-billed × max(0, paid rate − cache-read rate)`. The paid rate is the average cost per token for the current request's input and cache writes.

For the whole active branch, use **Session**. Its totals include summary calls and confirmed cache warming, so they can differ from the conversational requests you see.

Pi's extension API has no warm-completion event. If a warm finishes while Pi is idle, hide and show the widget to refresh it.
See the [cache accounting decision](https://github.com/narumiruna/pi-extensions/blob/main/docs/adr/0005-pi-cache-hit-monitor-confirmed-usage.md) for the rationale.

## 🚧 Limitations

- Missing cache accounting can leave values unavailable. All-zero cache fields alone do not prove a miss.
- `re-billed` compares token counts and cannot prove which exact serialized prefix bytes the provider cached.
- Cost estimates can differ from subscription billing.
- Pi's cache-warming decision can change, so confirmed usage cannot reliably be attributed to a particular extension.

## 🔎 Keywords

Pi extension, Pi coding agent, prompt cache, cache hit rate, token reuse, cache cost, observability, TypeScript widget.

## 📄 License

MIT. See [`LICENSE`](./LICENSE).
