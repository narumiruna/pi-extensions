# Codex Search

This project-local Pi extension searches the live web through the same standalone endpoint as Codex. In a trusted checkout, run `/reload`. If needed, run `/login` and select OpenAI Codex.

## Try it

Run `/codex-search Rust edition guide` for a short result in the Pi UI. This command leaves the conversation unchanged.

To have the model read and cite sources, ask it to use `codex_search`. For example, “Use codex_search to find the official Rust edition guide. Open the migration instructions and cite them.”

The tool accepts the search and page operations from Codex’s `web.run`. It can batch independent operations. A first call might look like this.

```json
{
  "search_query": [{ "q": "edition guide migration", "domains": ["doc.rust-lang.org"] }],
  "response_length": "short"
}
```

Use a returned reference ID or a URL to read a page. For example, if the first result has ID `turn0search0`, the next call can be

```json
{
  "open": [{ "ref_id": "turn0search0" }],
  "find": [{ "ref_id": "turn0search0", "pattern": "cargo fix" }]
}
```

Other operations include `click` for numbered links, `image_query`, `literature_search_query` on supported models, and `screenshot` for zero-based PDF pages. The tool returns the endpoint’s text and adds missing source links. Pi stores structured results in the tool details. The extension does not download image files.

## Requests and privacy

Pi manages the `openai-codex` OAuth login. Requests go to `https://chatgpt.com/backend-api/codex/alpha/search` with the search operations, Pi session ID, Codex model ID, live web access and a 10,000-token output budget. The session ID lets follow-up calls reuse result references. The extension omits the optional conversation history. Queries and URLs are sent to ChatGPT even when another provider runs the conversation.

Search uses the active Codex model. With another provider, it uses `gpt-6.2-sol` if registered, then the first registered Codex model. The alpha endpoint may be unavailable for some accounts. Requests time out after 60 seconds and do not retry automatically.

## Verification

Run these checks from the repository root. The tests use an in-memory OAuth fixture, a temporary Pi project and mocked HTTP responses.

```sh
node_modules/.bin/tsc -p .pi/extensions/codex-search/tsconfig.json
node_modules/.bin/biome check .pi/extensions/codex-search
node_modules/.bin/vitest run --root .pi/extensions/codex-search --no-cache --no-fsModuleCache
```
