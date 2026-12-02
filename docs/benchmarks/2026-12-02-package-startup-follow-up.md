# Package startup changes and decisions

The Pi Sync and daemon results are historical. They do not measure the [in-process Pi Sync runtime](../../packages/pi-sync/docs/daemon-retirement.md).

This follow-up implements the safe, measured cuts from the [38-package startup audit](2026-12-01-package-startup-audit.md). It keeps registration, required settings and recovery, and first-request tool definitions on the startup path. It moves optional implementations to first use. No package was published.

## Combined result

The **declared-package** stack reached its first RPC response in **625 → 514 ms warm** (18% faster) and **4,664 → 3,945 ms cold** (15% faster). The source stack is a separate workload because the root manifest still loads the repository source forwarders.

| Stack | Import warm, ms | First RPC warm, ms | Import cold, ms | First RPC cold, ms |
| --- | ---: | ---: | ---: | ---: |
| Declared package entries | 366 → 257 | 624.83 → 513.89 | 4,391 → 3,688 | 4,664.35 → 3,944.64 |
| Repository source entries | 2,265 → 2,242 | 2,569.44 → 2,635.00 | 6,926 → 6,915 | 7,211.02 → 7,213.32 |

Warm wall-time MAD (median absolute deviation) was 17.77 → 3.60 ms for the declared stack and 152.43 → 420.96 ms for source. The source stack did **not** establish a change in total startup time. Cold MAD was 87.45 → 149.77 ms for the declared stack and 199.04 → 420.77 ms for source. Startup figures are host-specific, not test thresholds.

### Reproduction and scope

- Base `68351374cff9683caeef200583ccc537cd7c68dc`; Pi 1.7.0, Node 26.11.1 on Linux x64/WSL2. Build before measuring. Use `npm run benchmark:extension-startup -- --entry <entry> --runs 5 --cache-mode warm` and repeat with `cold`. Repeat `--entry` in root-manifest order for the stack. Use the package directory for the declared entry and `src/index.ts` for the source entry. For paired runs, the reference uses baseline files and build outputs for changed packages; unchanged entries and dependencies are held fixed. Tests use fresh agent directories, no sessions saved, offline Pi and a local `gh` stand-in. No provider request is needed.
- Import is Pi's module-load timing, not just TypeScript transformation. First RPC includes Pi core and awaited session binding. Each series discards one warm-up. Cold disables the Jiti filesystem transform cache; it does not clear the OS file cache. Standalone results cannot be added to infer the stack gain. A clean-install smoke verifies compatibility, not the wall time of every npm installation.
- Real-terminal first frame, platform integration, and hosted providers were not measured. SDK fixtures exercise first use without opening a terminal. The [external checks](#compatibility-and-remaining-checks) cover the difference.

## Package decisions

### Changes retained

Figures are standalone first-RPC medians unless labeled otherwise. These tests exercise different workloads; their deltas are not the stack delta.

| Package | Observed result | Retained change and first-use check |
| --- | --- | --- |
| pi-inline | Declared 299 → 218 ms warm, 607 → 470 ms cold; source warm 313 → 272 ms | Load the settings screen on an owned `/inline` command. Use the shared split builder at the declared entry; keep the Git/source entry. The clean tarball passed a Jiti menu open/cancel and rendered an 8×6 fixture through the packaged thumbnail worker. |
| pi-agentfs | Without opt-in, warm 332 → 269 ms; cold import 347 → 230 ms in a wider-spread run | Load the workspace after opt-in and the interpreter on shell use. Verify requested workspaces install the same four tools and block host shell fallback before failure is possible. Offline package/SDK tests cover first shell, failure and drain; the clean tarball's SDK sample passes. |
| pi-illustrate | Warm 274 → 243 ms; cold import 279 → 246 ms | Both sanitizer imports use the existing Kit `/terminal-text` export. Keep source loading: no extra split build was adopted. Source Jiti fixture covers SVG and Mermaid workers and restored image projection. |
| pi-worktree | Cold 447 → 332 ms; warm 216 → 213 ms | Register the route eagerly and load Git/status/session work on command. First RPC menu warm 44.83 → 46.64 ms, cold 49.24 → 149.65 ms; cold first use pays most of the moved cost. Repeated tests open/cancel with Git fixtures, including a clean tarball. |
| pi-sync | Cold 825 → 797 ms, 1,088 → 1,002 ms on repeat; no consistent warm gain | Defer debug and background-only code without moving presence, readiness or pending transaction recovery. Fresh Jiti and configured RPC tests verify first debug use, log availability, recovery, reload and the authenticated embedded daemon. The audit's workspace remap is still diagnostic, not shipped. |
| pi-sync-daemon | Public client eager files 20 → 17; CLI 8 → 7. Native help 60.94 → 55.63 ms, `serve` ready 82.84 → 83.24 ms, authenticated lookup 5.06 → 4.80 ms; no clear client import time change (41.92 → 40.66 ms) | Load paged review, diagnostics and recovery on their owning routes. Preserve public API, the error class identity, owner checks and IPC handshakes. Tests cover late/cancelled page and recovery calls. The clean installed smoke uses the embedded and standalone CLI, including verified build identity, compatible reuse and incompatible refusal. |
| pi-starship | With a pinned CPU set, cold declared 674 → 639 ms and source 1,155 → 1,078 ms; warm effectively unchanged | Load Git/GitHub/GitLab readers only if the applied footer needs them. The earlier concurrent run was noisy; do not infer a warm win from graph size. A mocked footer renders its fallback and publishes an injected first result; previews do not start collectors. |
| pi-subagents | Declared cold 578 → 487 ms, source cold 766 → 600 ms | Load attachment validation and launcher on first spawn. Declared fake-child completion warm 35 → 39 ms, cold 34 → 125 ms; source pays more on first use. Keep the broker bind at startup: isolated median 1.56 ms does not justify sharing a new asynchronous credential gate. Both child URLs and cancellation are covered. |
| pi-inspect | Cold 481 → 370 ms; warm 234 → 224 ms | Load the viewer and collector only after consent. Real generated Jiti fixtures serve assets over loopback, then close and revoke them. The declined and stale import paths allocate no server. |
| pi-codex-compact | Source cold 698 → 617 ms and warm 371 → 299 ms; declared warm unchanged and cold inconclusive | Load only the selected transport, with ownership checked after loading and before dispatch. Tests use fake transports; projection, checkpoints and fallback stay in place. |
| pi-codex-imagegen | Cold 476 → 416 ms, 446 → 405 ms with reversed order; no clear warm win | Defer artifacts and compression without introducing a generated entry. Fake-provider tests keep output preflight before the request and preserve ownership, tool exposure and saved results. The first saved image in a Jiti fixture changed from 13.46 → 17.61 ms warm and 18.36 → 56.71 ms cold. |
| pi-fleet | Cold 490 → 469 ms; warm unchanged | Load launch and terminal-adapter code on spawn, not on child admission. Generated Jiti reaches the fake adapter; cancellation/replacement and local fixture child readiness pass. |
| pi-lsp | Cold 410 → 379 ms | Load the client after tool and path selection. Source and generated Jiti exercise diagnostics, fix and shutdown with a fake language server. |
| pi-otel | Cold 416 → 379 ms; warm unchanged | Load the recorder only with valid settings. Await it before binding so the first event is captured. Tested source and generated first trace via local OTLP/Langfuse fixtures, and packed durable SDK first use. The durable entry gains one small shared chunk. |
| pi-progress | Cold 446 → 405 ms | Load settings UI only through the owned TUI route; RPC guidance does not load it. Leave headless presentation unchanged. Generated Jiti and cancellation fixtures cover first use. |
| pi-github-pr | Mocked startup plus turn completion: three Git/`gh` calls → zero in print/JSON | Skip unobservable background status checks. Retain TUI/RPC status and polling. The count is not an awaited startup timing improvement. |
| pi-cache-hit-monitor | 10,000-entry branch: hidden startup 15.09 → 0.04 ms and hidden settle 12.85 → 0.01 ms; first show 15.47 → 24.12 ms | Scan only while visible. Hidden startup plus settle now perform no branch scans or model lookups. The first show pays the scan and reconstructs the current branch after intervening changes. |
| pi-goal | 10,000-entry legacy-tip fixture: 20,000 → 10,001 visits; no-match still 20,000 | Avoid allocating all legacy matches. Keep canonical precedence, newest-legacy authority and malformed-data behavior. This is a work count, not a startup timing claim. |

### Findings closed without a code change

| Package | Decision |
| --- | --- |
| pi-accounts | Retain the first-request credential gate. A populated canonical store takes one secure read; legacy migration costs more but is not the default path. A fixture confirmed canonical precedence, malformed-file protection and private permissions. |
| pi-analytics | Startup constructs a store but does not scan it. The menu and queries would need to move together; no startup storage work warrants this cut. |
| pi-btw | Keep eager lifetime/main-thread hooks. Settings and unused UI already defer. |
| pi-caffeinate | Disabled sessions skip settings; acquisition is already on agent start, and D-Bus is lazy. |
| pi-chat | Keep the one settings read and warnings. Only TUI auto-resumes; the network/UI graph is already lazy. |
| pi-chrome-devtools | A scoped graph probe removed about 10 KB but no eager external and added a chunk. Browser launch is already on demand; keep the owning state machine intact. No live browser test ran. |
| pi-context-management | The marker-free 10,000-entry fixture still needs 20,000 bounded recovery visits. Disabled settings are not proof there is no contract to restore. Retain startup recovery; no recall split was adopted. |
| pi-dotenv | A configured environment file must be read before later startup consumers. An absent flag performs no file read. |
| pi-files | A fixture changed settings between factory and first bind. The second read correctly reported the invalid value; replacement picked up later settings without changing the registered shortcut. Do not reuse the first snapshot. |
| pi-firecrawl | No startup API requests. Preserve existing tool exposure decisions and lazy UI; the execution-only cut does not remove artifact restoration. |
| pi-notes | No storage initialization before the command. A further module split is not justified by the small startup cost. |
| pi-notify | Retain user/project read and mutation order. No provider delivery happens during startup. |
| pi-plan-mode | The export-writer graph trial removed only 733 eager bytes and added an eager chunk. Keep admission, drafts and recovery eager and retain the existing lazy UI. |
| pi-recall | No startup branch scan or store construction. No further command split selected. |
| pi-stamp | Recent user/stamp markers make the scan short. Keep exact metadata and cost behavior, including branch lookup. |
| pi-statusline | The footer lookup probes two paths and reads local package manifests only for local sources. A 36-npm-package fixture read no manifests. No change without real-terminal evidence for a path-heavy configuration. |
| pi-ticker | Keep settings order and the detached, configured-only quote work. The UI already defers. |
| pi-tool | The default-off controller starts no timer or catalog query. The catalog/menu already defer. |
| pi-tui-kit | Keep root APIs and existing first-use code. The new isolated Node runs showed 86.98 ms root versus 1.40 ms terminal text; simulated first frames were 87.17 ms for actions, 165.66 ms for review and 108.57 ms for Mermaid. Prefer existing focused exports in consumers. |
| pi-usage | The settings split did not improve startup. A narrow query cut removed only about 3.4 KB and added a chunk. Keep synchronous exports and first-request Fast policy. |

## Compatibility and remaining checks

Follow [extension conventions](../extension-conventions.md), [settings](../extension-settings.md), [generated runtime verification](../runtime-builder.md), and, for this historical daemon build only, [ADR 0009](../adr/0009-pi-sync-ship-daemon-in-package.md). Source and generated checks keep command/tool rendering and registration available, exercise representative lazy paths through Pi Jiti, verify cleanup after replacement/shutdown, and keep configuration and the first-request model prefix unchanged. Pack and runtime checks are offline/local fixtures, not evidence of new registry publication.

Before claiming real-terminal readiness, compare the first Inline settings frame and copy/hover, Illustrate's Kitty preview, and Starship/Statusline's footer on a supported terminal. Native Fleet terminal adapters and other OS-specific behavior were not exercised outside deterministic fixtures. A maintained registry version and explicit publish approval are separate release requirements. At the time of this audit, Pi Sync needed a separate Changeset to adopt a new daemon build. The local test packages used the fresh workspace build.
