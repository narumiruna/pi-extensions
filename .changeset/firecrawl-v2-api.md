---
"@narumitw/pi-firecrawl": minor
---

Migrate `@narumitw/pi-firecrawl` from the Firecrawl v1 API to v2 before the December 10, 2026 v1 shutdown. Update the default base URL to `https://api.firecrawl.dev/v2`, replace v1-only scrape/crawl/map parameters (`jsonOptions`, `allowBackwardLinks`, `ignoreSitemap`, `sitemapOnly`) with their v2 equivalents (`formats` object items, `crawlEntireDomain`, `sitemap`), remove `maxDepth`, and add `maxDiscoveryDepth`. Note that `maxDiscoveryDepth` is not equivalent to `maxDepth`: it limits link hops rather than URL path segments (so a deeply nested page linked from the root can pass `maxDiscoveryDepth: 1`); use `includePaths` or `excludePaths` for path-depth filtering.
