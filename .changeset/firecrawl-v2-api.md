---
"@narumitw/pi-firecrawl": minor
---

Migrate `@narumitw/pi-firecrawl` from the Firecrawl v1 API to v2 before the December 10, 2026 v1 shutdown. Update the default base URL to `https://api.firecrawl.dev/v2`, replace v1-only scrape/crawl/map parameters (`jsonOptions`, `maxDepth`, `allowBackwardLinks`, `ignoreSitemap`, `sitemapOnly`) with their v2 equivalents (`formats` object items, `maxDiscoveryDepth`, `crawlEntireDomain`, `sitemap`), and update tests and documentation.
