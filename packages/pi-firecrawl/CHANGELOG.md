# @narumitw/pi-firecrawl

## 0.52.6

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.52.5

### Patch Changes

- [#2346](https://github.com/narumiruna/pi-extensions/pull/2346) [`4b6d41a`](https://github.com/narumiruna/pi-extensions/commit/4b6d41a843f584deac1556be0fedc0712111a04e) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove dedicated Help actions from slash command menus and submenus. Existing direct `help` subcommands and Status actions remain available.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.52.4

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.52.3

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.52.2

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.52.1

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.52.0

### Minor Changes

- 0365b5e: Migrate `@narumitw/pi-firecrawl` from the Firecrawl v1 API to v2 before the December 10, 2026 v1 shutdown. Update the default base URL to `https://api.firecrawl.dev/v2`, replace v1-only scrape/crawl/map parameters (`jsonOptions`, `allowBackwardLinks`, `ignoreSitemap`, `sitemapOnly`) with their v2 equivalents (`formats` object items, `crawlEntireDomain`, `sitemap`), remove `maxDepth`, and add `maxDiscoveryDepth`. Note that `maxDiscoveryDepth` is not equivalent to `maxDepth`: it limits link hops rather than URL path segments (so a deeply nested page linked from the root can pass `maxDiscoveryDepth: 1`); use `includePaths` or `excludePaths` for path-depth filtering.

### Patch Changes

- 7e6178d: Migrate the old hosted Firecrawl v1 URL to v2 when it is set through either endpoint environment variable. This includes equivalent HTTPS URLs with the default port or a mixed-case hostname. Leave custom URLs unchanged. Reject retired v1 request options before sending them and show their replacements. Keep the five-result search default unless the caller sets a limit.

## 0.51.6

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.51.5

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.51.4

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.51.3

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.51.2

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.51.1

### Patch Changes

- 956f531: Restore the Chrome DevTools and Firecrawl extensions as maintained packages, update runtime compatibility, and include package changelogs in published files.

## 0.51.0

### Minor Changes

- ea9cf7b: Default to five codemode-exposed Firecrawl capabilities without `firecrawl_load`. Existing settings without `toolMode` also adopt this default while preserving the saved tool selection. Enable Pi's codemode, or choose `lazy` in `/firecrawl settings` and `/reload` to restore the previous model-dependent lazy/eager behavior; `direct` declares the five tools without a loader.
  
  Add a SettingsList screen for mode and capability availability. Mode edits save immediately and apply at the next session start; availability edits apply immediately without overwriting a pending mode. Disabled capabilities are unreachable in every mode. Status distinguishes running and saved mode, effective exposure, and callable versus declared tools. Preserve existing commands, legacy settings precedence, and native-deferred fallback behavior.

## 0.50.5

### Patch Changes

- 8abd5b7: Keep generated extension runtime graphs inside Pi's Jiti-loaded TypeScript path to avoid duplicate peer-runtime evaluation during startup. Add measured generated runtimes for Context Management, Herdr, and TypeSafe Search.

## 0.50.4

### Patch Changes

- 67a3049: Adapt provider, transcript, usage, deferred-tool, and telemetry behavior to Pi's current runtime contracts, including accurate cache-warming accounting and exclusion from ordinary generation traces.

## 0.50.3

### Patch Changes

- bd00d53: Render standard horizontal frames around the remaining extension menus.

## 0.50.2

### Patch Changes

- 3effdd1: Use native deferred tool loading only on supported models and eagerly expose configured tools otherwise.

## 0.50.1

### Patch Changes

- 30bc076: Load each extension from a generated TypeScript runtime to reduce Jiti package startup work while preserving existing first-use boundaries.

## 0.50.0

### Minor Changes

- f4eb46a: Load Firecrawl API capability tools on demand through a persistent `firecrawl_load` tool.

  Treat the saved tool selection as the allowed lazy-load catalog and preserve stable prompt metadata while capabilities are deferred.

  Preserve unsaved catalogs across runtime reloads and restore allowed loaded capabilities from the active branch.

  Harden query ranking, settings validation and notices, and Unicode-safe display truncation.
