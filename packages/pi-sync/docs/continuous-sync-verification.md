# Continuous sync verification

This is a historical verification record. Continuous sync is retired; tests and commands below describe the original implementation and may no longer exist. See the [settings reference](../skills/configure-pi-sync/references/configuration.md#continuous-sync) for current recovery guidance.

Later recovery classification, deadline propagation, confirmed-refusal retry, and read-only allowance/capacity diagnostics are documented in [Autonomous and Continuous sync recovery boundaries](agent-continuous-hardening.md). Historical verification below retains the former **Agent mode** name for Autonomous sync and the maturity labels used at that time; recorded results are unchanged.

## Boundaries and semantic audit

The change is confined to Pi Sync and its Changeset. It adds no dependency, provider, public command, interval setting, environment variable, Pi core change or dependency on another extension. Continuous sync is a separate experimental opt-in; Agent mode alone retains its existing behavior.

Applicable guides are root and package `AGENTS.md`, `docs/extension-conventions.md`, `docs/extension-settings.md` and `docs/readme-conventions.md`. The final diff audit covered their touched-area and verification checklists for lifecycle, ownership, settings, transfers, cost and privacy, prefix stability, UI and packaging. No intentional parent-prefix transition is added.

Atomic guard creation, renewal, stale takeover, malformed records, future clocks, partial publication, replacement and process exit were checked against the installed `proper-lockfile` implementation.

### Lock order and migration

A standby never waits for election while holding an operation lock. An idle owner does not block foreground state access, but a live lease defers migration. Moving the state directory does not grant new requests.

### Detection and failure decisions

Native watching is a hint, not authority. Unknown event names are ignored because they can refer to private writes; the periodic scan covers them without a self-trigger loop.

Opaque assistant/Git errors are not guessed from text and remain blocked. Unknown, authentication and storage failures require a relevant configuration change or explicit retry.

The rolling model window does not prevent read-only checks, conflict-free progress or journal recovery. Full/invalid accounting blocks new requests rather than pruning spent evidence. These are request bounds, not a currency cap or an exactly-once billing guarantee.

## Deterministic verification

Existing Agent mode, backend, settings, session-protection and recovery tests pass. Every Vitest test retains the normal 5,000 ms limit.

In the convergence fixture, local and remote-only edits converge without manual commands. A server-observed outage recovers automatically, and an idle standby takes over after the owner exits.

Final verification:

| Check | Result |
| --- | --- |
| `npm run check` | Builds, Biome, package boundaries and workspace typechecks passed. Existing informational lint notices remain. |
| `npm test` | 637 files passed, one skipped; 9,206 tests passed, two skipped. |
| Continuous regression suite | 99 tests across 12 files, included in the full gate; all 16 authorization regression cases failed before the fix and passed afterward. |
| Generated Jiti/build tests | Command, startup and continuous paths passed against conditional loopback storage. |
| README heading audit | Required headings/order checked across all 36 active package READMEs. |
| Package build, RPC and archive | Passed as described below. |

## Startup timing report verification

This evidence predates the shared log. Session-start capture still governs the client timing display; daemon file logging uses the root setting at the next applicable owner, job, or cycle boundary. The [legacy daemon guide](daemon-migration.md) describes the later shared-log design.

Entry renderers and live append events were checked at the declared Pi peer floor. Automatic sync and startup transfer remain Off when not authorized. No new watcher, timer, setting, command, provider request, or model-visible prefix transition is added.

The package-directory RPC smoke verifies exactly two timing reports, conditional loopback publication, zero provider requests, and released ownership. The startup timing fix passed both root gates, the package pack workflow, archive inspection, generated-runtime tests, and the fenced-code-aware README heading audit.

Physical-terminal visual acceptance and production storage/provider behavior remain unverified by this fix. Automated native rendering and RPC tests do not replace that acceptance. Existing installed npm copies are not modified by a source checkout; the user must explicitly load the local build or install a later release. No package was published, tagged, or installed into the user's managed npm root.

## CLI, package and load checks

The required package build and dry-run pack use:

```sh
npm --workspace @narumitw/pi-sync run build --if-present
npm run package:pack -- sync
```

An actual temporary archive is produced with `npm pack --workspace @narumitw/pi-sync --pack-destination <temporary-directory>`. Inspection checks its built entrypoint, lazy chunks, source and installed documentation, and excludes private state, tests and `node_modules`. No package publication, visibility change, tag or release workflow is performed.

A disposable agent directory loads the built package through non-interactive RPC with extensions, MCP, skills, templates and context discovery disabled, offline mode, and an explicit `-e ./packages/pi-sync`. The default-Off smoke checks command discovery, manager/Settings navigation, unchanged settings bytes and orderly exit without provider work.

`test/continuous-cli-smoke.ts` is a standalone smoke compiled by the test build. It prepares only synthetic text and a loopback conditional backend, waits for CLI readiness, then verifies automatic publication without a manual sync command. The durable provider count remains zero and the lease is absent after orderly exit. It does not open a TUI or contact a production storage/model service.

Separate-process load samples compare main commit `76ac610e` with Continuous sync Off, using the same installed dependencies and disposable agent directories after one discarded warmup:

| Build | Module import samples (ms) | RPC first-response samples (ms) |
| --- | --- | --- |
| Main baseline | 501, 482, 475 | 214, 194, 203 |
| Continuous sync Off | 503, 490, 494 | 221, 217, 214 |

These host-specific samples include cold-process module evaluation. They establish no timing threshold or performance improvement.

## Limits and unverified paths

No new live provider request was needed. The earlier Agent mode provider smoke is not evidence for this scheduler, and these fixtures do not measure semantic model accuracy. Production Git/S3/WebDAV services, provider-specific opaque errors, Windows and Android were not live-tested here; deterministic fallback/contract tests do not establish live-platform support.

All participating Pi processes must be upgraded before enablement. Older clients do not implement continuous election/accounting. The lease does not exclude arbitrary editors or writers in other processes, and the change adds no atomic local compare-and-swap or lossless live-session guarantee. Unsupported conflicts, uncertain journals and invalid private evidence retain review barriers. Private accounting remains retained and bounded; filling its limit requires repair rather than an automatic reset.
