# Generated-runtime builder

`scripts/runtime-builder.mjs` owns repository build policy; package wrappers own entrypoints, banners, temporary-directory prefixes, eager boundaries, and focused validators. It is not a published runtime dependency. Generated packages continue to load without this repository tooling.

The root manifest declares the shared builder's exact `esbuild` production dependency and the lockfile records it at the root. Workspace declarations alone are insufficient: Node resolves the root module's imports from `scripts/`, so builds and prepack must not depend on npm hoisting workspace dependencies.

## Scope and verification

The applicable guide is `docs/extension-conventions.md`, especially **Build-backed Jiti runtimes** and **Documentation and verification**.

| Touched area | MUST rules | Verification |
| --- | --- | --- |
| Bundling | Externalize package imports, preserve dynamic boundaries and exact emitted import paths | Metafile comparison, shared contract, parsed generated imports, package Jiti tests |
| Build output | Deterministic source-mapped staging; validate before publication; remove stale files; restore prior output after failure | SHA-256 baseline comparison, shared failure-injection tests |
| Package loading | Preserve standalone entrypoints, registration, lazy activation and lifecycle | Existing package-local generated-entry tests and package-directory Pi smokes |
| Repository tooling | Keep package-specific policy local; no published builder dependency | Diff and manifest review; root builds, boundaries, typechecks and tests |

The shared tool does not own runtime source, settings, commands, UI, model-visible prefixes, or package dependencies. Its root production dependency also supports Git installation preparation. Existing lifecycle and cancellation tests remain local. No Changeset is needed for output-equivalent repository tooling; changes to published behavior belong to the affected package.

## Production Git preparation

`scripts/prepare.mjs` prepares the Kit runtime before building Inspector assets. Git hook installation is a separate `prek install` step. Pi Git installs omit development dependencies, so `scripts/prepare-kit-runtime.mjs` emits ESM JavaScript without TypeScript tooling. It preserves package imports and lazy boundaries. The preparer validates exact relative targets and source maps before replacing `dist`. If publication fails, it restores the previous directory or retains a named backup. Concurrent preparation and crash recovery are not supported.

This preparation does not replace the Kit package build or prepack, which still emit library declarations. Root checks build Kit before typechecks and consumer tests. `test/prepare-kit-runtime.test.ts` verifies output, failure recovery, and production loading through Pi's Jiti loader without development tools.

<a id="pi-syncs-embedded-daemon"></a>

## Legacy Pi Sync embedded daemon

The following records the old build and smoke procedure. It applies only to historical revisions before [daemon retirement](../packages/pi-sync/docs/daemon-retirement.md). Current Pi Sync builds its engine with the normal Jiti runtime and does not stage or load a separate process.

Build the complete local `@narumitw/pi-sync-daemon` workspace before building or packing `@narumitw/pi-sync`. The dependency-ordered root `npm run build` builds both in that order. The daemon's full build hashes its source and build inputs before compilation and rejects changes detected before writing `.daemon-build.json` in the workspace root, outside published `dist`. Build from stable inputs; the comparison does not make concurrent editing or building safe. Pi Sync checks that the workspace version matches its `devDependencies` range, that resolution points to that workspace, and that the record matches current source, build inputs, and emitted JavaScript and maps. Runtime-only Git preparation is not a substitute for this build; it serves the repository's source entrypoint.

Pi Sync's wrapper stages the daemon's native files, license, and version metadata under `dist/daemon/`, and writes `dist/package.json` to map private `#pi-sync-daemon` imports from the Jiti graph to the native files. The package validator checks those mappings and the native graph's exact import targets, separately from the common `.ts` chunk validator. The embedded CLI is `dist/daemon/dist/cli.js`. The [decision record](adr/0009-pi-sync-ship-daemon-in-package.md) explains why only this CLI loads the pinned SDK bootstrap, and why the staged daemon metadata omits `type`.

For an installed-artifact smoke on Linux, run the dependency-ordered build and pack both packages with `npm pack --ignore-scripts`. Use separate temporary npm roots for Pi Sync, the standalone daemon, and the host Pi SDK. Prepare a fresh npm cache with only the declared external dependencies (including Kit), then install the Pi Sync tarball offline with `--omit=peer`. Confirm that the cache contains no registry metadata or artifact for the standalone daemon. Install the standalone daemon from its local tarball and run:

```sh
env -u NODE_PATH node packages/pi-sync/test/installed-artifact-smoke.mjs \
  /path/to/installed/pi-sync /path/to/host/npm-root /path/to/installed/pi-sync-daemon
```

The smoke uses Pi's Jiti loader, a temporary agent root, and real local IPC. It does not contact a storage backend or invoke a model. The foreground command graph keeps Kit and the interactive ignore-file editor behind their first-use boundaries. Plain ignore-file guidance can be shown without importing that editor.

## Variation audit

All 29 original builders were compared with `pi-analytics` after normalizing only the package-specific temporary names. Shared behavior includes the esbuild options, staging, dependency exclusion, static eager traversal, banners/maps, owned output paths, cleanup, and backup/rename recovery.

`Kit` below means `@narumitw/pi-tui-kit`. The wrappers retain the complete literal input lists. All migrated wrappers keep their original banner, staging prefix and test-output prefix.
This historical audit includes `pi-typesafe-search`, now archived under `deprecated/`, and `pi-herdr`, now removed. Neither runs in the active build and test gates.

| Package(s) | Package-owned differences | Classification / disposition |
| --- | --- | --- |
| pi-analytics, pi-btw, pi-file-context, pi-firecrawl, pi-github-pr, pi-lsp, pi-usage, pi-worktree | No forbidden eager source; forbid Kit and subpaths | Declarative; migrate |
| pi-accounts | Account menu lazy | Declarative; migrate |
| pi-context-management | Settings menu lazy | Declarative; migrate |
| pi-caffeinate | Also forbid eager dbus-native | Declarative; migrate |
| pi-chat | Network, directory, menu, chat-view and widget lazy; alternate banner | Declarative; migrate |
| pi-chrome-devtools | Menus and WebMCP modules lazy; alternate banner | Declarative; migrate |
| pi-codex-compact | Settings menu lazy; alternate banner | Declarative; migrate |
| pi-fleet | Menu lazy; alternate banner | Declarative; migrate |
| pi-goal | Menu and settings UI lazy; alternate banner | Declarative; migrate |
| pi-herdr | Menu lazy; allow two exact Kit presentation leaves | Declarative; migrate |
| pi-plan-mode | Seven UI modules lazy; alternate banner | Declarative; migrate |
| pi-progress, pi-typesafe-search | No forbidden eager externals | Declarative; migrate |
| pi-recall | Menu and picker lazy; alternate banner | Declarative; migrate |
| pi-stamp | Menu lazy; allow exact Kit terminal-text leaf; no standalone .js-file guard | Declarative; migrate with shared generated-file validation |
| pi-starship | Eleven command/collector modules lazy; exact Kit/yaml bans include dynamic external edges; reject call-time createRequire | Declarative graph policy and focused file validator; migrate |
| pi-statusline | Commands lazy; exact Kit ban includes dynamic external edges; alternate banner | Declarative; migrate |
| pi-subagents | Two named entries, distinct banner; reject non-src inputs and eagerly reachable child bridge; require bridge path literal | Declarative entries and focused graph/file validators; migrate |
| pi-sync | Seventeen first-use inputs must exist and remain lazy; Kit/parser subpath bans include dynamic external edges; parsed import validation; no public rename seam | Declarative boundaries and focused graph validator; migrate; share parsed validation and publication seam |
| pi-ticker | Two menus lazy; forbid only exact Kit root, permit subpaths and dynamic external edges; validate all relative import extensions | Declarative; migrate with shared parsed import validation |
| pi-tool | Catalog lazy; alternate banner | Declarative; migrate |
| pi-otel | Separate TypeScript and JavaScript graphs, library-chunks, tsc declaration generation, cross-graph and declaration validation | Retain local builder and all tests: migration would require a second build pipeline/declaration hook used by no other package |

The original migration replaced import-like string matching with parsed, non-bundling esbuild validation. In the generated Jiti graph, every relative static import, re-export and dynamic import must target an emitted `.ts` file exactly. Ordinary strings are not imports. Stray `.js` output is rejected outside any separately validated native runtime directory.

## Builder contract

See [`createRuntimeBuilder`](../scripts/runtime-builder.mjs) for wrapper options and callback arguments. Package validators add to the common checks; they cannot replace them.

Only `dist` and the wrapper's test-output prefix are writable. Staging must be a build-owned sibling, and symlink outputs, staging links and parent aliases are rejected. Output ownership is checked again after validation. Publication preserves the previous directory until staging validates, restores it if the final rename fails, and retains a recovery backup if restoration itself fails. This is same-filesystem rename publication, not a cross-process lock or crash-durable transaction; concurrent builds of one destination are not supported.

## Migration evidence

Baseline: `130ded9e`, clean worktree, all workspace builds successful, 29 builder test files and 158 tests passing. Temporary snapshots record every generated file hash, parsed import, output metafile and main eager graph. Migration comparisons are performed in small groups before proceeding.

All 28 migrated runtimes (250 generated files) match the baseline byte-for-byte, including maps, parsed imports, normalized output metafiles, eager inputs and externals. Comparisons passed after groups of 8, 7, 8 and 5 migrations and after the final build; Langfuse output also remains unchanged. The sorted `[package, path, SHA-256]` inventory digest is `5911d3cfbb4f6a1b0eb0c3ccc91a563d2004d064bfbed02c3bff1f7a809fa78d`.

Initial migration verification passed:

- `npx vitest run test/runtime-builder.test.ts packages/*/test/build-runtime.test.ts`: 30 files, 204 tests, unchanged 5,000 ms limit.
- `npm run typecheck`, `npm run check`, and plain `npm test`: 445 files, 5,147 tests.
- Each migrated workspace's explicit build, followed by `pi --no-extensions --no-skills -e ./packages/pi-<name> --list-models` with isolated agent directories: 28 successful loads.
- `npm pack --workspace <name> --dry-run --json` for all 28 migrated packages: generated entries, every generated file and licenses present; build scripts excluded.
- Package-local Jiti tests cover simple analytics loading; lazy stamp, ticker and sync flows; subagents' separate credential-backed child entry; and starship's specialized resolution validator. Existing source-graph, session replacement and shutdown tests remain local.

Semantic review covered all wrapper variations, exact imports, peer externalization, deferred boundaries, stale-output removal, destructive paths, symlink aliases, cleanup and restoration. Thirty-four retained package-specific test ASTs are unchanged. An assertion-level follow-up audit also recovered specialized checks embedded in removed generic tests: btw's abort-aware markdown import, caffeinate's lazy D-Bus import, plan-mode's generated interactive UI and external questionnaire, and statusline's source mapping remain package-local. Generic external-import assertions run through the shared contract for every wrapper. Runtime source, package manifests, published dependencies, settings, commands, UI and prompt behavior are unchanged.

Review follow-up verification passed: 30 focused files / 209 tests; `npm run typecheck`, `npm run check`, and plain `npm test` (445 files / 5,152 tests); and 28 isolated Pi package-directory smokes. All 250 generated files remain byte-identical to the pre-review output. The checks retain the 5,000 ms test timeout.

An isolated workspace fixture using the actual analytics source and build wrapper reproduced `ERR_MODULE_NOT_FOUND` for root build and prepack under `npm install --install-strategy=nested`; the original package-local builder passed with that same installation. Adding the root declaration made both shared-builder commands pass. The manifest/lock regression test also failed before the fix and passed afterward. `npm install` changed only the root lockfile declaration and reported no vulnerabilities.

The parser and ownership checks deliberately close validation gaps without changing generated output. No release, visibility change or live-provider request is required. Checks ran on Linux; Windows/macOS behavior, simultaneous writers and crash durability were not newly verified. The latter two remain outside the builder contract.
