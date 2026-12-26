# @narumitw/pi-lsp

## 0.49.15

### Patch Changes

- [#2404](https://github.com/narumiruna/pi-extensions/pull/2404) [`1787bd7`](https://github.com/narumiruna/pi-extensions/commit/1787bd7d874cc6e450d18da00f104a05fe7d04a1) Thanks [@narumiruna](https://github.com/narumiruna)! - Include recent server warnings, errors, and stderr in initialization and diagnostics timeouts. Limit the amount of server output shown and remove terminal control sequences.

## 0.49.14

### Patch Changes

- 7f103ae: Update Sharp to 0.35.6 in Inline and minimatch to 11.0.10 in Sync. Update cross-spawn to 8.0.0 in LSP to better preserve quoted arguments passed through Windows batch launchers.

## 0.49.13

### Patch Changes

- aede3f3: Load the LSP client only when a selected tool route needs to start a server. Keep tool registration, configuration checks, and session shutdown behavior unchanged.

## 0.49.12

### Patch Changes

- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.

## 0.49.11

### Patch Changes

- 246a2cb: Advertise literal code-action support so language servers can resolve deferred fixes.
- c6ee85e: Fix language-server command resolution and batch-file launching on Windows.

## 0.49.10

### Patch Changes

- df7c88e: Resolve default and relative LSP workspace roots against the active session working directory instead of the Pi launch directory.

## 0.49.9

### Patch Changes

- 68c4b95: Update runtime dependencies and preserve Pi tool-context types through the LSP session lifecycle guard for compatibility with current Pi releases.

## 0.49.8

### Patch Changes

- 8abd5b7: Keep generated extension runtime graphs inside Pi's Jiti-loaded TypeScript path to avoid duplicate peer-runtime evaluation during startup. Add measured generated runtimes for Context Management, Herdr, and TypeSafe Search.

## 0.49.7

### Patch Changes

- 756e1e2: Cancel and drain session-owned LSP calls during shutdown and reload, including partially initialized servers. Keep resource cleanup independent of status UI failures, preserve original operation errors, and prevent cancelled continuations from writing fixes or starting another diagnostics route. Share client lifetime handling between diagnostics and fixes.

## 0.49.6

### Patch Changes

- c23e604: Key published diagnostics by a canonical file path so equivalent URI encodings are matched, and wait for each LSP process to exit before completing shutdown.

## 0.49.5

### Patch Changes

- 30bc076: Load each extension from a generated TypeScript runtime to reduce Jiti package startup work while preserving existing first-use boundaries.

## 0.49.4

### Patch Changes

- 9b96a71: Use Pi's host-provided coding-agent and TypeBox runtimes instead of installing duplicate copies.
