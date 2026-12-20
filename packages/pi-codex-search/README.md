# 🔍 pi-codex-search

[![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Search the live web in Pi with your OpenAI Codex login. No separate API key is needed.

## ✨ Features

- Run `/codex-search <query>` to see a short result without adding a conversation turn.
- Let the model use `codex_search` to search, open pages, follow links, and cite sources across calls in the same session.

## 📦 Install

This package is not yet published to npm. From the repository root, try it for one session:

```sh
pi -e ./packages/pi-codex-search
```

To keep using the local checkout:

```sh
pi install ./packages/pi-codex-search
```

This package replaces `.pi/extensions/codex-search`. If you already load all extensions from the repository root, do not install a second copy.

## 🚀 Quick start

1. In Pi, run `/login` and select **OpenAI Codex** if you are not signed in.
2. Run `/codex-search Rust edition guide` to see the results in the Pi UI.
3. To have the model read and cite sources, ask: “Use `codex_search` to find the official Rust edition guide. Open the migration instructions and cite them.”

## 🛠️ Tool examples

`codex_search` accepts the search and page operations from Codex’s `web.run`. It can batch independent operations. For example, restrict a search to the Rust documentation:

```json
{
  "search_query": [{ "q": "edition guide migration", "domains": ["doc.rust-lang.org"] }],
  "response_length": "short"
}
```

Use a returned reference ID or a URL to read a page. If the first result has ID `turn0search0`, the next call can open it and find text:

```json
{
  "open": [{ "ref_id": "turn0search0" }],
  "find": [{ "ref_id": "turn0search0", "pattern": "cargo fix" }]
}
```

Other operations include `click` for numbered links, `image_query`, `literature_search_query` on supported models, and `screenshot` for zero-based PDF pages. The tool returns the endpoint’s text and adds missing source links. Pi stores structured results in the tool details. The extension does not download image files.

## 🔒 Requests and privacy

Pi manages the `openai-codex` OAuth login. Requests go to `https://chatgpt.com/backend-api/codex/alpha/search` with the search operations, Pi session ID, Codex model ID, live web access and a 10,000-token output budget. The session ID lets follow-up calls reuse result references. The extension omits the optional conversation history. Queries and URLs are sent to ChatGPT even when another provider runs the conversation.

Search uses the active Codex model. With another provider, it uses `gpt-6.2-sol` if registered, then the first registered Codex model. The alpha endpoint may be unavailable for some accounts. Requests time out after 60 seconds and do not retry automatically.

## Verification

Run these checks from the repository root. The tests use an in-memory OAuth fixture, a temporary Pi project and mocked HTTP responses.

```sh
npm run check --workspace @narumitw/pi-codex-search
npm exec -- vitest run packages/pi-codex-search/test
npm run package:pack -- codex-search
```

## 🔎 Keywords

Pi, OpenAI Codex, ChatGPT, web search, citations

## 📄 License

[MIT](./LICENSE)
