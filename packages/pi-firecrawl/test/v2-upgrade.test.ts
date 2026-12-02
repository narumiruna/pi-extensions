import assert from "node:assert/strict";
import { type JsonObject, validateToolArguments } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { normalizeApiUrl, resetConfiguredApiUrl } from "../src/client.js";
import { crawlTool, mapTool, scrapeTool, searchTool } from "../src/tools.js";

const page = { url: "https://example.test" };
const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ success: true }));

beforeEach(() => {
  fetch.mockClear();
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("FIRECRAWL_API_KEY", "test-key");
  vi.stubEnv("FIRECRAWL_API_URL", undefined);
  vi.stubEnv("FIRECRAWL_BASE_URL", undefined);
  resetConfiguredApiUrl();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetConfiguredApiUrl();
});

function execute(tool: typeof scrapeTool | typeof crawlTool | typeof mapTool | typeof searchTool, args: JsonObject) {
  const { ctx } = createMockContext();
  const call = { type: "toolCall", name: tool.name, id: "test", arguments: args } as const;
  return tool.execute(call.id, validateToolArguments(tool, call), undefined, undefined, ctx);
}

test.each([
  { name: "no override", primary: undefined, fallback: undefined, endpoint: "https://api.firecrawl.dev/v2" },
  {
    name: "old hosted primary override",
    primary: " https://api.firecrawl.dev/v1/// ",
    fallback: "https://backup.example.test/v2",
    endpoint: "https://api.firecrawl.dev/v2",
  },
  {
    name: "old hosted alias",
    primary: undefined,
    fallback: "https://api.firecrawl.dev/v1",
    endpoint: "https://api.firecrawl.dev/v2",
  },
  {
    name: "old hosted primary override with the HTTPS default port",
    primary: "https://api.firecrawl.dev:443/v1",
    fallback: undefined,
    endpoint: "https://api.firecrawl.dev/v2",
  },
  {
    name: "old hosted alias with a mixed-case scheme and hostname",
    primary: undefined,
    fallback: "HTTPS://API.Firecrawl.Dev/v1",
    endpoint: "https://api.firecrawl.dev/v2",
  },
  {
    name: "old hosted override with an equivalent path",
    primary: "https://api.firecrawl.dev/v1/.",
    fallback: undefined,
    endpoint: "https://api.firecrawl.dev/v2",
  },
  {
    name: "custom primary override with the same path",
    primary: "https://firecrawl.example.test/v1/",
    fallback: "https://api.firecrawl.dev/v1",
    endpoint: "https://firecrawl.example.test/v1",
  },
])("Firecrawl resolves the request URL for $name", async ({ primary, fallback, endpoint }) => {
  vi.stubEnv("FIRECRAWL_API_URL", primary);
  vi.stubEnv("FIRECRAWL_BASE_URL", fallback);
  resetConfiguredApiUrl();

  await execute(scrapeTool, page);

  assert.equal(fetch.mock.calls.length, 1);
  assert.equal(fetch.mock.calls[0]?.[0], `${endpoint}/scrape`);
});

test.each([
  "http://api.firecrawl.dev/v1",
  "https://api.firecrawl.dev:8443/v1",
  "https://api.firecrawl.dev.example.test/v1",
  "https://api.firecrawl.dev/V1",
  "https://api.firecrawl.dev/v1//.",
  "https://user@api.firecrawl.dev/v1",
  "https://api.firecrawl.dev/v1?",
  "https://api.firecrawl.dev/v1#",
  "not a URL",
])("Firecrawl does not rewrite a distinct or invalid endpoint: %s", (endpoint) => {
  assert.equal(normalizeApiUrl(endpoint), endpoint);
});

const retiredCalls = [
  [scrapeTool, { ...page, jsonOptions: {} }, 'jsonOptions. Put options in a formats item: { type: "json"'],
  [scrapeTool, { ...page, formats: ["screenshot@fullPage"] }, 'Use { type: "screenshot", fullPage: true }'],
  [crawlTool, { ...page, maxDepth: 1 }, "maxDepth. Use includePaths or excludePaths"],
  [crawlTool, { ...page, allowBackwardLinks: true }, "allowBackwardLinks. Use crawlEntireDomain"],
  [crawlTool, { ...page, ignoreSitemap: true }, 'ignoreSitemap. Use sitemap: "skip"'],
  [mapTool, { ...page, ignoreSitemap: false }, 'ignoreSitemap. Use sitemap: "skip"'],
  [mapTool, { ...page, sitemapOnly: true }, 'sitemapOnly. Use sitemap: "only"'],
  [crawlTool, { ...page, scrapeOptions: { jsonOptions: {} } }, "scrapeOptions.jsonOptions"],
  [crawlTool, { ...page, scrapeOptions: { formats: ["screenshot@fullPage"] } }, "in scrapeOptions.formats"],
  [searchTool, { query: "example", scrapeOptions: { jsonOptions: {} } }, "scrapeOptions.jsonOptions"],
  [searchTool, { query: "example", scrapeOptions: { formats: ["screenshot@fullPage"] } }, "in scrapeOptions.formats"],
] as const;

test.each(retiredCalls.map(([tool, args, guidance]) => ({ tool, args, guidance })))(
  "$tool.name rejects retired input before fetching and reports: $guidance",
  async ({ tool, args, guidance }) => {
    await assert.rejects(
      () => execute(tool, args),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.startsWith("Firecrawl v2 does not support "), error.message);
        assert.ok(error.message.includes(guidance), error.message);
        return true;
      },
    );
    assert.equal(fetch.mock.calls.length, 0);
  },
);

const formats = [
  "markdown",
  { type: "screenshot", fullPage: true },
  { type: "json", prompt: "Extract the title." },
] as const;
const scrapeOptions = { formats };

const validCalls = [
  [scrapeTool, "/scrape", { ...page, formats }, { ...page, formats }],
  [crawlTool, "/crawl", { ...page, scrapeOptions, sitemap: "skip" }, { ...page, scrapeOptions, sitemap: "skip" }],
  [mapTool, "/map", { ...page, sitemap: "only" }, { ...page, sitemap: "only" }],
  [searchTool, "/search", { query: "example" }, { query: "example", limit: 5 }],
  [searchTool, "/search", { query: "example", scrapeOptions }, { query: "example", scrapeOptions, limit: 5 }],
  [
    searchTool,
    "/search",
    { query: "example", scrapeOptions, limit: 10 },
    { query: "example", scrapeOptions, limit: 10 },
  ],
] as const;

test.each(validCalls.map(([tool, path, args, expected]) => ({ tool, path, args, expected })))(
  "Firecrawl sends the expected v2 payload for $path (case $#)",
  async ({ tool, path, args, expected }) => {
    await execute(tool, args);
    assert.equal(fetch.mock.calls.length, 1);
    const [url, init] = fetch.mock.calls[0] ?? [];
    assert.equal(url, `https://api.firecrawl.dev/v2${path}`);
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init?.body)), expected);
  },
);
