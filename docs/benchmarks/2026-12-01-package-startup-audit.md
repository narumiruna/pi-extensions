# Package startup audit

For the retained changes and final measurements, see the [implementation follow-up](2026-12-02-package-startup-follow-up.md). The daemon measurements and recommendations are historical and do not apply to [in-process Pi Sync](../../packages/pi-sync/docs/daemon-retirement.md).

The largest measured difference is the entrypoint: loading all 36 extension packages reached the first RPC response in **0.56 s warm / 3.88 s cold**, versus **2.19 s / 6.07 s** for all 36 repository source entrypoints. The no-extension control was **0.19 s / 0.18 s**. Use the package entrypoint when diagnosing installed-user performance. Source timing is still relevant to Git installs and repository development. Do not extrapolate these workloads to users who load only a few extensions.

For warm package startup, the measured opportunities are AgentFS, Inline, and Illustrate. A disposable prototype with those three changes reduced warm wall time by **71 ms** in the all-package stack. For cold startup, also investigate Sync's embedded daemon import graph and the eager graphs of Starship and Subagents. Usage is expensive cold, but deferring its Settings UI alone did not help. Plan Mode's cold cost is high, but admission and workflow restoration must finish before the first turn.

## Scope and method

- Revision `68351374cff9683caeef200583ccc537cd7c68dc`; Pi `1.7.0`, Node `26.11.1`, Linux x64 on WSL2 `6.18.33.2-microsoft-standard-WSL2`, Ryzen 9 7950X3D. `npm install` and `npm run build` passed before the measurements. Build time is not part of startup.
- The 36 active extension packages use real, separate Pi RPC processes. Each case starts with a new empty Pi agent directory, disables automatic resource loading, sets `PI_OFFLINE=1`, and sends only `get_commands`. The response follows extension session binding. An additional warm all-package run registered all 36 factories without any `extension_error`; Chrome DevTools and Firecrawl emitted their expected missing-`codemode` warnings with the built-in extensions disabled.
- The package case uses each workspace directory's declared entry. The source case uses `src/index.ts`. These are not clean npm tarball installations. The other two active packages are a library and a local daemon; their timings are separate.
- Each series has one warm-up and five measured processes, or seven measured processes for the no-extension controls and single-package prototypes. Reported values are medians. Warm mode uses a primed Jiti transform cache. Cold mode disables it; it does not flush the OS file cache. Timings are not test thresholds.
- **Import** is the sum of Pi's integer-millisecond `module import` marks. It includes dependency resolution and evaluation as well as transformation. Pi marks factories separately. **RPC** is wall time from process launch to the first successful response; it includes Pi core, factories, and awaited session initialization. Do not add isolated import times. Shared state shifts import cost toward earlier extensions in a combined run.
- Offline RPC does not measure actual terminal readiness. Pi draws before TUI extension binding has finished. Footer setup, initial rendering, long resumed sessions, real configuration and provider traffic can change the ranking. No model request, browser launch, or real terminal interaction was measured.

## Combined results

Milliseconds. Parentheses contain the median absolute deviation (MAD) of wall time, a measure of sample spread.

| Entries | Import warm / cold | First RPC warm | First RPC cold |
| --- | ---: | ---: | ---: |
| None | 0 / 0 | 185.60 (2.00) | 184.35 (1.56) |
| All package directories | 325 / 3,641 | 558.38 (1.11) | 3,880.12 (29.62) |
| All repository source entries | 1,942 / 5,831 | 2,186.05 (17.96) | 6,068.24 (62.09) |

The package-directory series used alphabetical order; the source series used the root manifest order. The package-only rerun in manifest order measured 557.29 ms warm / 3,832.89 ms cold, close to the initial result. On the original warm package stack, AgentFS accounted for 97 ms of import, Inline 48 ms, and Sync 34 ms. On the warm source stack, Starship accounted for 280 ms, Usage 182 ms, and Plan Mode 136 ms. Those are observations in that order, not the amount saved by removing each package.

## Per-package results and next steps

Times are milliseconds, warm / cold. `Same entry` means the package already points at source; a duplicate series is not needed. Each proposed split is a hypothesis unless listed in the prototype results below.

| Package | Package import | Source import | Package RPC | Assessment |
| --- | ---: | ---: | ---: | --- |
| pi-accounts | 17 / 278 | 50 / 376 | 204 / 465 | Measure a populated account store. [`account-store.ts`](../../packages/pi-accounts/src/account-store.ts) does synchronous canonical/legacy probes, temp cleanup and secure read in the default factory. Preserve canonical precedence, migration, private-file checks and first-request credential readiness. |
| pi-agentfs | 109 / 263 | Same entry | 287 / 440 | High warm priority. [`factory.ts`](../../packages/pi-agentfs/src/factory.ts) eagerly loads the database workspace and shell interpreter even without `--agentfs-path`. Defer those implementations, not host-command blocking or the required tool replacements. The SDK must still register tools at factory time and expose `ready()`. |
| pi-analytics | 13 / 208 | 39 / 288 | 190 / 379 | Low. The default store does not scan at startup. Defer the menu and query implementation together only if useful; the store itself imports queries. Keep collection and persistence independent of the UI. |
| pi-btw | 15 / 220 | 47 / 295 | 190 / 394 | Low. The main UI, settings and model selection already load on first use. Retain eager lifetime and main-thread delivery hooks. |
| pi-cache-hit-monitor | 34 / 171 | Same entry | 205 / 339 | Try hidden-start on a long resumed branch. [`cache-hit-monitor.ts`](../../packages/pi-cache-hit-monitor/src/cache-hit-monitor.ts) rebuilds metrics when hidden, then again on show. Rebuild from the current branch when shown; cover compaction, tree changes and RPC text mode. |
| pi-caffeinate | 12 / 168 | 27 / 202 | 186 / 341 | Low. D-Bus and platform inhibition are already deferred; the disabled path skips settings. Do not defer required settings diagnostics to the first run. |
| pi-chat | 15 / 236 | 47 / 288 | 194 / 409 | Low. UI and swarm implementations are already lazy. A non-TUI settings fast path could remove an awaited read, but would also change invalid-settings reporting. Preserve TUI auto-resume and replacement cleanup. |
| pi-chrome-devtools | 16 / 289 | 75 / 406 | 195 / 465 | Cold candidate. Defer launcher and screenshot implementation from the eager browser/session layer; startup does not launch Chrome. Keep trust, configuration precedence, exposure and first-request tools intact. |
| pi-codex-compact | 14 / 270 | 100 / 390 | 192 / 447 | Cold/source candidate. [`remote.ts`](../../packages/pi-codex-compact/src/remote.ts) imports all three transports; load the selected one in the compaction route. Keep projection, checkpoints, cancellation and fallback available. |
| pi-codex-imagegen | 27 / 225 | Same entry | 205 / 400 | Menu is already lazy. The generation path can own the artifact/zlib implementation, with output preflight still before the provider call. Keep schemas, exposure and saved-result rendering eager. |
| pi-context-management | 14 / 229 | 46 / 291 | 205 / 407 | Profile long resumed branches. A disabled setting does not rule out a historical contract that needs reconciliation. A smaller candidate is command/tool-only recall implementation. |
| pi-dotenv | 16 / 100 | Same entry | 192 / 276 | No change. The factory only reads a file when `--env-file` is present; delaying it would change when the environment becomes visible. |
| pi-files | 31 / 283 | 75 / 370 | 210 / 457 | Measure duplicate preference reads at factory and first bind, plus eager editor/Git helpers. Share only when initial freshness is preserved. Keep shortcut registration, scope restoration, edit restrictions and status eager. |
| pi-firecrawl | 14 / 195 | 56 / 275 | 191 / 373 | Low. UI is already lazy and startup does not make an API request. If needed, move execution code without changing direct, codemode or native deferred exposure and settings precedence. |
| pi-fleet | 15 / 303 | 74 / 418 | 191 / 480 | Cold candidate. Keep controller, tools and child admission eager; load terminal adapters and launcher only for spawn. Preserve injected terminal behavior, reload rejoin and rollback. |
| pi-github-pr | 13 / 138 | 16 / 152 | 192 / 318 | Background resource candidate, not a blocking import issue. [`github-pr.ts`](../../packages/pi-github-pr/src/github-pr.ts) starts Git/watch/`gh` work without awaiting it. Skip status-only work in print/JSON, including refresh hooks, but keep RPC status. |
| pi-goal | 31 / 347 | 138 / 516 | 210 / 526 | Keep session restoration, wait state and first-turn goal contract eager. Profile the legacy branch search on long histories; avoid allocating a filtered branch for its final match if equivalent. Menus are already lazy. |
| pi-illustrate | 62 / 251 | Same entry | 237 / 424 | Two eager imports of the Kit root only need the sanitizer. Use the existing `/terminal-text` entry. Resvg and Pele already run in a first-use child. If bundled, validate worker paths and restored previews. |
| pi-inline | 97 / 358 | Same entry | 272 / 531 | High warm and cold priority. [`inline-markup-extension.ts`](../../packages/pi-inline/src/inline-markup-extension.ts) eagerly imports the settings menu, prompt editor, diff and Kit root. Defer the menu; a bundle is also worth testing. Preserve initial Markdown and copy settings, and check the image worker's emitted path. |
| pi-inspect | 19 / 222 | 97 / 362 | 197 / 404 | Source candidate. [`extension.ts`](../../packages/pi-inspect/src/extension.ts) loads collector/feed/server before the user consents to open the viewer. Import after consent and recheck ownership before allocation. Keep observation hooks, injected ports and entry-relative browser assets. |
| pi-lsp | 16 / 205 | 50 / 286 | 190 / 380 | Low warm priority. Language servers already start on tool use. Defer runner/client imports if needed, not tool definitions or trusted-project config checks. |
| pi-notes | 25 / 187 | Same entry | 205 / 361 | Low. Startup does not initialize storage. Move the default storage implementation into `/notes` only if it shows up in the eager graph; keep injected storage and cancellation behavior. |
| pi-notify | 15 / 204 | 98 / 343 | 191 / 381 | Low installed, source candidate. Menu and delivery are not on startup. If settings I/O dominates in a configured profile, check whether user and project reads can overlap without changing mutation ordering, precedence or warning order. |
| pi-otel | 20 / 239 | 56 / 310 | 201 / 431 | Medium. The OpenTelemetry SDK already waits for valid config. Consider deferring the recorder in the unconfigured case; preserve first-event capture, stale-runtime disposal and flush semantics. |
| pi-plan-mode | 34 / 422 | 188 / 709 | 214 / 613 | High cold cost, not a general deferral candidate. The main UI is already lazy. Try smaller command-only graph cuts such as the export writer. Keep draft/recovery admission, resumed/forked state and plan contracts ready. |
| pi-progress | 32 / 238 | 148 / 307 | 213 / 415 | Defer the settings screen. If needed, skip presentation allocation in print/JSON, including tree changes; keep RPC presentation, progress restoration and context reconciliation. |
| pi-recall | 16 / 145 | 28 / 181 | 192 / 319 | Low. Command-only extraction and storage modules can be deferred together if measurable. Recheck the owner before reading the branch. |
| pi-stamp | 15 / 213 | 55 / 323 | 190 / 389 | Low. Menu is already lazy. Profile long histories before cutting timestamp and cost restoration; confirm all consumers before gating TUI work by mode. |
| pi-starship | 42 / 440 | 320 / 824 | 240 / 627 | High cold/source candidate. Workspace collectors already defer by reachability. [`pi-starship.ts`](../../packages/pi-starship/src/pi-starship.ts) still imports Git, GitHub and GitLab collector modules. Split synchronous comparison/expiry from query work, then load the latter only when the footer needs it. Measure actual footer readiness separately. |
| pi-statusline | 19 / 234 | 92 / 359 | 228 / 413 | Profile actual TUI footer mount. [`statusline.ts`](../../packages/pi-statusline/src/statusline.ts) synchronously inventories installed packages before mounting the footer in TUI; RPC does not exercise that scan. If moved off the mount path, preserve alias/warning freshness and owner checks. |
| pi-subagents | 39 / 393 | 142 / 519 | 223 / 576 | High cold/source candidate. [`tools.ts`](../../packages/pi-subagents/src/tools.ts) pulls in attachment validation and child launch code and awaits a loopback broker at session start. Split spawn-only implementation first. A later broker change must await one race-safe listener before issuing credentials. Keep tool order, definitions, renderers and both child entry paths. |
| pi-sync | 65 / 653 | 157 / 502 | 255 / 862 | Largest isolated cold package entry. Prioritize the embedded host-client graph and configured readiness, not previously deferred commands, snapshots or recovery implementation. Preserve presence, pending-transaction recovery, authenticated owner and attach gates. |
| pi-ticker | 29 / 158 | 43 / 181 | 214 / 330 | Low. Menus are lazy and only configured sessions with UI start the unawaited quote cycle. Keep settings order, first widget publication and polling cancellation. |
| pi-tool | 28 / 157 | 38 / 178 | 211 / 338 | Low. Catalog and menu already defer. Consider a lighter widget controller only if disabled startup is measured as costly. Keep the first enabled publication and observation of external tool changes. |
| pi-usage | 17 / 489 | 204 / 745 | 200 / 676 | Cold/source candidate, cheap warm. Deferring the Settings UI alone did not help in the prototype. The provider graph is pinned by extension imports and synchronous public exports. Split async query implementation from sync metadata/normalizers only if the supported exports, account guards and first-request Fast policy stay intact. |
| pi-worktree | 13 / 218 | 34 / 277 | 187 / 394 | Thin command registration can defer Git/status/session modules to `/worktree`. Measure the first menu as well as startup; warm package startup is already close to the control. Keep settings reload/flush and mode guards eager. |

## Separate workloads

**TUI Kit** is a native JavaScript library. In seven fresh Node processes per case, its root import took 74.92 ms, `/terminal-text` 1.08 ms, `/markdown` 52.98 ms, and `/selectors` 55.97 ms. The mocked action menu reached its first frame at 75.17 ms, code review at 136.72 ms and Mermaid preview at 93.87 ms, including import. These are not real terminal measurements. Prefer focused imports in consumers that need only small helpers. The first-use paths for Highlight.js and Mermaid already exist; do not make synchronous public Kit APIs asynchronous to improve import timings.

**Sync Daemon** has no Pi extension entry. In seven fresh Node processes or disposable roots per case: public client import 41.04 ms; CLI help including process launch 59.64 ms; `serve` to `booting` IPC 54.61 ms and to `ready` IPC 80.41 ms; authenticated lookup/hello of the ready owner 4.51 ms. Consider route-local launcher/status imports for CLI help and recovery-only imports in the client. Keep error class identity, lock and owner publication, version checks and the authenticated handshake.

**Configured Sync** with a fresh agent directory, loopback WebDAV URL, `automatic: false`, and no approved handover: first RPC was 453.25 ms when Pi started the embedded daemon (MAD 4.53), or 371.64 ms with that daemon already running (MAD 1.85). Both were warm Jiti; each used five measured processes. Both emitted the expected handover warning. These figures cover local admission and daemon startup/reuse, not adopted-daemon bootstrap, transaction recovery, network sync or automatic transfer. The daemon was stopped after each sample.

## Prototype probes

The prototypes are disposable copies, not package changes or verified release candidates. Timings use the same Pi RPC harness. The root dependency tree and Pi version are held fixed. The reference for each row is its unmodified disposable copy. Bundle probes use the repository's builder and its exact import-path validation; that does not prove worker or UI behavior.

| Prototype | Warm RPC, ms | Cold RPC, ms | Conclusion |
| --- | ---: | ---: | --- |
| Inline: defer settings menu only | 288.93 → 230.13 | 545.90 → 487.97 | First low-scope change. The unused menu imports enough code to matter even without a build. |
| Inline: generated runtime only | 288.93 → 228.17 | 545.90 → 451.62 | Bundling and menu deferral address different costs. |
| Inline: generated runtime plus deferred settings | 288.93 → 192.25 | 545.90 → 400.90 | Best Inline startup result. Check worker staging and first settings open before adopting. |
| Illustrate: use two `/terminal-text` imports | 233.70 → 217.10 | 421.30 → 404.43 | Small change with a measurable gain. |
| Illustrate: focused imports plus generated runtime | 233.70 → 193.55 | 421.30 → 361.10 | More gain, but preserve worker resolution and native rendering. Do the small change first. |
| AgentFS: defer workspace and shell implementation | 283.96 → 239.13 | 440.51 → 387.20 | Better than bundle-only for warm startup without the opt-in flag. |
| AgentFS: generated runtime only | 283.96 → 262.49 | 440.51 → 405.74 | Does not remove eager evaluation of the database or shell implementation. |
| Codex Imagegen: generated runtime only | 222.72 → 205.63 | 430.44 → 390.09 | Measurable, but weigh the small warm gain against build and release maintenance. |
| Usage: defer Settings UI | 195.60 → 203.00 | 687.50 → 692.78 | No startup win demonstrated. Import medians were 17 → 18 ms warm and 496 → 499 ms cold. Do not prioritize this cut for performance. |
| Worktree: defer Git/status/session command graph | 199.64 → 192.66 | 396.63 → 304.07 | Clear cold win; warm import changed only 13 → 12 ms. |

The manifest-order stack rerun used five measured processes per case. The first batch combines Inline's bundle plus deferred settings, AgentFS's deferred workspace and shell, and Illustrate's focused imports. Compared with the unmodified manifest-order stack, first RPC fell **557.29 → 485.99 ms warm** (12.8%) and **3,832.89 → 3,604.76 ms cold** (6.0%). Warm MAD was 4.38 → 4.49 ms; cold MAD was 61.48 → 20.03 ms. Inline alone changed those medians to 512.21 ms warm and 3,710.07 ms cold. Do not add standalone prototype gains; the stack shares loaded dependencies.

The warm first-use probes used seven measured processes per case. Worktree's first RPC `select` request after `/worktree` was 39.75 → 39.69 ms; the probe cancelled it without performing a worktree action. AgentFS with `--agentfs-path` on a new disposable database was ready at 280.74 → 253.01 ms. The database was created without any extension error. The AgentFS probe did not measure the first shell command, and the Worktree probe did not measure a cold first menu. Inline's first TUI menu and the two image workers were not exercised.

**Sync's cold outlier is mostly in the embedded graph.** In an unconfigured diagnostic copy, changing only the generated bundle's daemon specifiers to use the local workspace daemon instead of the embedded copy changed cold import from **682 to 360 ms** and cold RPC from **896.41 to 550.54 ms**. Warm RPC changed from 250.81 to 240.52 ms. In a separate `JITI_DEBUG` trace, Jiti transpiled 52 embedded daemon `.js` files; it loaded the equivalent workspace entries natively. Do not use the trace timings as benchmark samples. This isolates the resolution/layout cost, not a production replacement. The [embedded daemon decision](../adr/0009-pi-sync-ship-daemon-in-package.md) intentionally omits `type: module` so the host uses Pi's peer aliases. Do not add it indiscriminately or restore a registry dependency. First try reducing the eager embedded client surface: separate recovery, debug and transfer-only imports from presence and readiness, and keep host and child runtime identities intact. Test the packed artifact with `--omit=peer`, ready-owner reuse, pending recovery and generated lazy routes.

## Verification for a follow-up change

1. Measure both declared package and source entries, with the same package order for stack comparisons. Report medians and MAD for warm/cold Jiti, plus the first affected command or first terminal frame. Add configured or resumed-session fixtures where the opportunity is settings, restoration, IPC or a footer rather than module import.
2. Keep command, tool and renderer registration synchronous where it forms the startup contract. Compare first-request tool names, schema order and model-visible prefix if the change touches any of them. Recheck ownership, abort, lifecycle generation and mutable settings after every new import await. Verify that another static dependency does not leave the target code eager.
3. Follow [extension conventions](../extension-conventions.md), [settings guidance](../extension-settings.md) where applicable, and the [runtime builder guide](../runtime-builder.md) for a generated runtime. Check exact emitted import and worker/asset paths. Use the real Jiti loader for a representative lazy route. Run `npm run check` and `npm test`, and pack/smoke affected packages as required. This audit does not claim those implementation gates for the prototypes.

Repeat the primary series from the repository root:

```sh
npm install
npm run build
for mode in warm cold; do
  npm run benchmark:extension-startup -- --baseline --runs 7 --cache-mode "$mode"
  npm run benchmark:extension-startup -- --entry ./packages/pi-inline --runs 5 --cache-mode "$mode"
  npm run benchmark:extension-startup -- --entry ./packages/pi-starship/src/index.ts --runs 5 --cache-mode "$mode"
done
npm run benchmark:tui-kit-runtime -- --runs 7
```

Replace the single entries with the other package paths, or repeat `--entry` for a combined run. The complete source stack is `package.json` → `pi.extensions`; the complete package stack is the corresponding package directories. Do not use these host-specific values as CI thresholds.
