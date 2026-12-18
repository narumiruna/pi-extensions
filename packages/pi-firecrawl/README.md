# 🔥 pi-firecrawl — Scrape and Research the Web from Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-firecrawl)](https://www.npmjs.com/package/@narumitw/pi-firecrawl) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Use [Firecrawl](https://www.firecrawl.dev/) to research the web from Pi.

## ✨ Features

- Discover URLs before scraping a site for clean Markdown.
- Crawl a website for a migration or audit.
- Search documentation while implementing a change.

## 📦 Install

Install persistently:

```bash
pi install npm:@narumitw/pi-firecrawl
```

Run once from npm:

```bash
pi -e npm:@narumitw/pi-firecrawl
```

Build and run a local checkout from the repository root:

```bash
npm --workspace @narumitw/pi-firecrawl run build
pi -e ./packages/pi-firecrawl
```

Pi extensions run with your user permissions.
Review third-party extension source before installing it.

## 🚀 Quick start

Set `FIRECRAWL_API_KEY`, enable Pi's codemode with `"defaultTools": ["+codemode"]` in Pi's `settings.json`, and start Pi with the extension.
Ask the agent to search or scrape a page through Firecrawl using codemode.
Run `/firecrawl settings` to choose another tool mode or change capability availability.

## ⚙️ Settings

Set a Firecrawl API key before running Pi:

```bash
export FIRECRAWL_API_KEY=fc-your-key
```

For a custom endpoint that supports v2, set `FIRECRAWL_API_URL`:

```bash
export FIRECRAWL_API_URL=https://firecrawl.example.com/v2
```

If `FIRECRAWL_API_URL` or `FIRECRAWL_BASE_URL` still points to the old hosted `https://api.firecrawl.dev/v1`, update or remove it. The extension maps that setting to v2, but does not migrate custom URLs.

After changing Tool mode in `/firecrawl settings`, run `/reload`. Capability changes apply immediately. Closing the screen does not undo saved changes.

For manual edits, use `${PI_CODING_AGENT_DIR:-~/.pi/agent}/pi-firecrawl.json` and run `/reload`.

If you used Lazy loading before the switch to Codemode, choose `lazy` and run `/reload` to restore that workflow.
Rename the deprecated `pi-firecrawl-settings.json` to `pi-firecrawl.json` unless the new file already exists. The new file takes precedence. Support for the old name will end in a future major release.

## 🛠️ Tools

Set `limit` explicitly when comparing `firecrawl_search` with Firecrawl v2: the extension requests five results by default, while the API defaults to ten.

### Upgrade tool calls from Firecrawl v1

- Replace `jsonOptions` with a `formats` item such as `{ "type": "json", "prompt": "Extract the page title." }`. Replace `"screenshot@fullPage"` with `{ "type": "screenshot", "fullPage": true }`. These replacements also apply inside `scrapeOptions` on crawl and search calls.
- On crawl calls, replace `allowBackwardLinks` with `crawlEntireDomain`. Use `includePaths` or `excludePaths` instead of `maxDepth` to limit URL path depth. `maxDiscoveryDepth` limits link hops, not URL path depth.
- On crawl and map calls, replace `ignoreSitemap: true` with `sitemap: "skip"`. On map calls, replace `sitemapOnly: true` with `sitemap: "only"`. For normal discovery, omit `sitemap` or set it to `"include"`.

If your code parses tool output, use `data.web` for search results and `links[].url` for map URLs. See [Firecrawl's migration guide](https://docs.firecrawl.dev/migrate-to-v2) for more details.

### Tool exposure

Use a Pi release with tool exposure support. If you enable codemode after starting Pi, run `/reload`.
Pi's `--tools` flag is an allowlist for extension tools too; a list that omits the Firecrawl capabilities prevents codemode from discovering or calling them.
Choose `lazy` or `direct` if you do not want to enable codemode.

On models without native deferred tools, Lazy loading exposes the allowed tools together to avoid invalidating the prompt cache. It stays eager after a model switch to avoid removing tool definitions mid-session.

If a call reports a missing API key, configure the key instead of retrying.

## 🔒 Security and privacy

Firecrawl API tools send requested URLs, options, and related data to the configured API endpoint.
Review the endpoint's privacy policy before sending private or authenticated URLs.

Choose a trusted endpoint: it receives `FIRECRAWL_API_KEY` as a bearer credential.
Truncated response artifacts use private temporary files, remain available only for the current session, and are removed on shutdown or reload.

## 🧪 Examples

Call `firecrawl_scrape` to scrape a page as Markdown:

```json
{
  "url": "https://example.com",
  "formats": ["markdown"]
}
```

Call `firecrawl_map` to discover URLs on a small site:

```json
{
  "url": "https://example.com",
  "limit": 20
}
```

Call `firecrawl_crawl` to start a crawl with Markdown extraction:

```json
{
  "url": "https://example.com",
  "limit": 10,
  "scrapeOptions": {
    "formats": ["markdown"]
  }
}
```

## 🔎 Keywords

Pi extension, Pi coding agent, Firecrawl, web scraping, web crawling, URL discovery, web search, markdown extraction, AI research agent, TypeScript Pi tools.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
