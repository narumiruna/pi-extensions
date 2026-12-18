# Autonomous and Continuous sync recovery boundaries

This is a historical audit of the retired Autonomous and Continuous sync implementations. Its commands and model diagnostics are not available in the current release.

The audited implementation distinguishes a rejected pre-publication observation from an uncertain publication. Unknown errors do not become retryable because their text looks temporary.

## Failure classification audit

A generic authorization error is not a `stale` observation. The audit retained the existing review requirements and safe journal retirement rules. It did not authorize inferring an ancestor, bypassing partial-sync policy, or automatically republishing or rolling back an uncertain transfer.

## Resolver cancellation

SDK runtime/session construction and atomic private-file writes have no interruptible publication boundary. Pi Sync awaits those operations, checks cancellation around them, and drains the actual prompt and callbacks before releasing its claim and disposing the SDK session. It does not abandon them with `Promise.race()`. Installed Pi `AgentSession.abort()` waits for idle; `dispose()` is not a substitute for awaiting abort.

A request reservation published before cancellation remains spent. An atomic candidate replacement or remote commit remains committed. Provider content and charges cannot be recalled. The resolver deadline and outer startup/Continuous deadlines are separate; cleanup can take additional time.

## Confirmed refusal retry

Ordinary Sync now retains its existing cached-result policy. **Retry refused model result…** is a manager-only action, not a new public command, flag, or setting.

The action requires Autonomous sync, foreground TUI/RPC, an accepted baseline, matching current evidence, a valid cached refusal, and no pending merge journal. A pending journal must be reconciled through ordinary Sync now or reviewed recovery first. Opening the manager may show the action before eligibility is known; activation checks it without dispatching when those conditions are absent.

When the current policy requires separate automatic-transfer approval, the manager opens that review inline before checking the refusal. Declining returns to the menu without starting the retry. Approval applies to the enabled automatic modes even if the retry is later cancelled; it does not authorize work after the last Pi exits. The retry rechecks the approved settings and rule source before it can dispatch or apply a result.

One fresh request is permitted for the reviewed candidate. A second refusal, malformed response, cancellation before acceptance, or changed evidence does not replace the active refusal. Pi Sync archives the refusal privately before replacing it. Failed replacement retains the old result; a failure after replacement publication still retains the archive. The existing candidate format is unchanged, and older readers ignore the archive names.

Retry does not reset Continuous request counts, remove candidates, or add background confirmation dialogs. A reviewed retry is a separate manual authorization and can incur another charge even when the automatic window is full. It does not authorize retries for another candidate if evidence changes later.

## Read-only diagnostics

Window allowance is not dispatch authority. Candidate, capacity, ownership, and safety checks still apply.

The owner's model is unavailable unless authoritative owner data supplies it; the current observing session is not evidence of another owner's model. Invalid records are retained and do not represent unused allowance. Full accounting requires reviewed repair, not count pruning or deletion. Candidate and refusal archives remain retained without automatic pruning.

## Verification

The audit follows root and package `AGENTS.md`, `docs/extension-conventions.md`, `docs/extension-settings.md`, and `docs/readme-conventions.md`. It checks touched-area requirements, asynchronous cancellation/disposal/replacement/shutdown, prefix stability, atomic private publication, unchanged settings/accounting formats, TUI/RPC behavior, and package boundaries.

The [quality corpus](agent-quality-verification.md) defines structural expectations; mocked replies do not measure model accuracy.

Verification uses the Node version pinned by `.node-version` and its bundled npm. A full serial run used Vitest's public `VITEST_MAX_WORKERS=1` override on a busy host. The final full gate also passes with the standard worker configuration; the 5,000 ms test limit is unchanged.

| Check | Evidence |
| --- | --- |
| `npm run check` | Builds, Biome, package boundaries, and workspace typechecks pass. Existing informational lint notices remain. |
| Full `npm test` with pinned Node | 744 files pass; 13,103 tests pass and 19 existing tests are skipped; zero unhandled errors. The earlier full serial run also passed before two final owner-expiry cases were added. |
| Original-source regressions | Two recovery cases fail with `blocked/unknown`, the disclosure preflight fails with one request instead of zero, and all nine resolver deadline regressions fail before the fix. The fixed focused recovery/preflight/deadline/Jiti run passes 35 tests. |
| Generated Jiti runtime | Command, startup, Continuous, and confirmed-refusal retry resolve synthetic conflicts against conditional loopback WebDAV. The retry loads its lazy review chunk and retains a refusal archive. |
| Package-directory RPC, default Off | Command discovery and manager/Settings navigation pass; settings bytes remain unchanged and no agent run or scheduler/resolver resource starts. |
| Package-directory RPC, Continuous On | A synthetic local edit publishes automatically to loopback storage; durable provider count is zero and the scheduler lease is absent after orderly exit. |
| Package build and archives | Package build, `npm run package:pack -- sync`, and a real temporary archive pass. All 306 files match the runtime/docs boundary; no tests, private state, credentials, or `node_modules` are included, and Pi peers stay external. |
| README and semantic review | Required headings/order pass for all 36 package READMEs; changed local links resolve. Independent source review and the final diff audit cover correctness, trust boundaries, lifecycle, persistence, compatibility, regressions, and scope. |

Earlier verification exposed test typing/lint issues, fixture assumptions, and an asynchronous menu-factory adapter regression; these were corrected and the affected suites rerun. The final manager checks cover 35 refusal UI cases, including owner expiry before a recovery warning. Source review also corrected no-consent partial progress, premature refusal replacement, and silently dropped recovery decisions. A full run with the shell's older Node passed all 13,099 executed tests but failed the repository's pinned-Node setup assertion; it is not a passing gate. Earlier parallel attempts also hit host-load timeouts. No timeout was increased or failing suite skipped to obtain a result.

No live provider, production Git/S3/WebDAV, Windows, or Android verification is claimed. The corpus does not measure production semantic model accuracy. No package publication, tag, visibility change, release workflow, or live model request is part of this change.

## Downgrade and recovery

Stop Continuous sync and drain all participating owners before downgrade. Disable Autonomous sync too if autonomous startup work must stop. Reconcile pending journals with the current runtime. Preserve backups, snapshots, accepted and refused candidates, unresolved groups, and request accounting. This change adds no settings, accounting, or candidate schema migration. Do not delete private state to regain allowance or blindly republish an uncertain transfer.
