# Sync TUI behavior contract

This reference records the setting and transfer contracts used by the TUI. It does not add a settings format or change transfer authorization.

## Action palette

The `/sync` TUI manager uses Kit's public `ChoiceScreen` without search. It shows up to six choices and scrolls when more are available or the terminal is short. Ordinary rows contain only labels; the selected action's short description appears below the list. Selection survives a cancelled operation. Navigation, confirmation, cancellation, focus and constrained-height framing remain Kit-owned. Normal bracketed paste delivered by Pi does not navigate or activate actions. RPC keeps an unfiltered list with the established **Sync now** label and a **Done** exit; TUI displays **Sync…** for that same action.

The homepage shows setup/storage, cached remote observations, last applied state and relevant automatic-transfer permissions. It does not render scheduler owners, leases, request accounting or candidate limits. Recorded background phases and successful background-transfer timestamps are explicitly historical; neither replaces a fresh remote check. Missing records show **not yet observed**, and unreadable or invalid records show **Unknown**. Last applied does not invent a timestamp or direction.

**View differences** and `/sync diff` share the same read-only comparison. TUI lists changed paths as **Local only**, **Remote only**, or **Different**. Select a file to load its unified diff (`− Local`, `+ Remote`). The review floats on terminals with at least 24 columns and five rows when opened; smaller terminals use the inline view. Escape returns to the selected file and filter; Ctrl+C closes the review. Binary, over-limit, and session files show a notice instead of text. If the retained comparison expires or the setup changes, reopen **View differences** to refresh. The comparison uses neither the last sync as a baseline nor transfer permission. RPC retains the summary and does not request file bodies. **History** offers repair only when the active WebDAV snapshot is missing from History. It discloses the temporary conditional-write probe and history update before asking for consent and revalidates the reviewed setup and remote head before changing history.

The attention widget retains its labeled muted separator and one body row: **Open /sync to review** with the setup name. It remains passive, preserves collapse state and observation classification, and exposes detailed reasons through the manager and existing notifications. Session replacement, shutdown and stale asynchronous publication retain their existing cleanup guards.

Verification follows `docs/extension-conventions.md`, `docs/extension-settings.md`, and `docs/readme-conventions.md`. Palette tests cover bounded rendering, stable normal-height navigation, selected-action help, ignored typing and paste, non-default bindings, RPC and owner cancellation; existing transfer and stale-setup tests remain applicable. Physical-terminal appearance with the target font and pane sizes requires maintainer inspection. Live provider/backend behavior, Windows and Android were not newly verified by this presentation change. No settings schema, Kit API, transfer authorization or model-visible prefix changes are intended.

## Settings

All settings are private to this device. There are no project overrides. Defaults and validation are defined in `src/settings/settings-validation.ts` and `src/settings/config.ts`; mutation is owned by `settings-management.ts` and `settings-store.ts`.

| Row | Persisted fields and default | Scope | Save and effective time |
| --- | --- | --- | --- |
| Included paths | `sync.include`, explicit array | Current setup | Draft, then exact Save/Discard review; subsequent operations |
| Compare included paths | `sync.include` | Current setup | Review remote policy and fresh head before save; does not transfer files without explicit Continue |
| Machine-local fields | `sync.localFields`, absent | Current setup | Input and compatibility review; subsequent snapshots exclude whole settings.json root fields; directional migration required |
| Automatic sync | `sync.automatic`, explicit boolean; setup proposes Off | Current setup | Immediate save; next session start checks once; subsequent shutdown pushes all selected content only if sessions included; reload skips shutdown push |
| Startup transfer | `sync.automaticTransfer`, false | Current setup | Immediate save; enabling schedules next session start; independent of Automatic sync |
| On setup switch | `onSwitch`, `ask-before-pull` | All setups | Immediate save; subsequent switches |
| Storage location | `storage.bucket`, `branch`, `path` as applicable | Current setup | Reviewed save; changes future destination without moving remote history |
| Manage sync setups | `syncSetups`, `activeSyncSetup` | This device | Existing reviewed catalog flows; replacing/removing the current setup closes its old settings owner |
| Manage storage connections | `storageConnections` | Shared by named setups | Existing affected-setup review; changes future operations |
| Merge settings fields | `sync.mergeSettings`, false | Current setup | Immediate save; opt-in merge on subsequent sync with a verified ancestor |
| Content merge / partial progress | `sync.mergeContent`, `sync.partialSync`, false/false | Current setup | Explicit compatibility review and atomic save; Off, Merge only, Merge + partial, Partial only preserve all combinations |
| Max file size / Max directory size | `sync.maxFileSizeMiB`, `sync.maxDirectorySizeMiB`, both absent | Current setup | Independent inputs; review before upgrading the settings document to version 9; subsequent transfers only. See [transfer size limits](../skills/configure-pi-sync/references/configuration.md#transfer-size-limits). |
| Skip secret scan | `skipSecretScan`, false | All setups | Immediate save; subsequent manual/automatic pushes |
| Show sync status | `showStatus`, true | All setups | Immediate save and immediate status visibility change; notifications/widgets remain |
| Debug mode | `debug`, false | All setups | Immediate save; Pi logging, timing display, and `pi_sync_debug` use the next TUI/RPC session start or `/reload`; daemon log uses the next owner or job boundary |

Opening foreground Settings cancels and drains startup work. Simple changes report saving, then one setting-specific confirmation or an error in Pi's notifications. Back does not undo successful saves; cancelling a draft or compatibility review leaves that change unsaved. In a transfer-size input or its version-upgrade review, Ctrl+C discards the draft and closes the `/sync` flow; ordinary cancellation returns to Settings. A failed save retains the previous document and effective/displayed value. Completed transfers are never undone by changing a preference.

Writers queue the complete read-modify-write operation, hold the cross-process lock through validation and same-directory atomic replacement, preserve unknown fields and private permissions, and refuse invalid existing files. UI changes do not replace those writers.

### Debug mode verification

The row retains its **On**/**Off** values, existing save queue, and failure rollback. Changing it does not change the current Pi session's captured preference. Timing reports still use custom transcript entries in TUI and notifications in RPC, with no protocol or model-context changes. Print and JSON modes add no client log writes. The daemon's separate file-logging preference comes from the root at its own boundaries, not from the client timing flag. See the [Debug mode reference](../skills/configure-pi-sync/references/configuration.md#debug-mode).

Check the setting's save and rollback with non-default bindings and verify next-session activation in both directions. Exercise TUI and RPC timing delivery, cancellation and session replacement, and print/JSON framing. Separately verify concurrent client/daemon appends, unsafe file and write failure isolation, local-only snapshot and watcher policy, detached owner logging, and disablement without owner replacement. Use a package-directory RPC smoke and inspect both package archives; the earlier timing-only checks do not establish shared-file behavior.

## Presentation decisions

Selecting **Settings** in `/sync` opens **Pi Sync Settings** directly as one searchable flat list with no category navigation or headings. Included paths, Excluded paths, and Compare included paths keep both content policies together. Excluded paths has a transactional JSON-array draft and reviewed Save/Discard/Continue flow; other rows retain their existing actions and save behavior. Typing searches the list. Back returns directly to the manager; hard Ctrl+C closes the flow. No `/ Search` hint is added because slash is ordinary search text.

The existing public Kit settings adapter is retained rather than adding a second selector or accessing private Pi fields. Installed `SettingsList` provides `updateValue()` and `selectItem()`, but has no injected keybinding or awaited-save/rejection contract and does not expose search focus. Kit already owns ordered pending changes, rollback, retained search/selection, IME focus, bounded frames, and clipped mouse coordinates. This is an intentional existing deviation from the literal native-component convention. No new Kit API, dependency floor, or release is required. A package-owned public rendering boundary returns no lines at zero width and retains the selected row (or search when nothing matches) below five content rows; compact mouse events map back to the original rendered row. It does not access private component state or add key handlers. Search placeholder and position-footer relocation remain unsupported by that public API; the existing native-style hints and position indicator are retained rather than patched through private fields.

**Last applied snapshot** shows an opaque ID, shortened only if it exceeds the menu's display limit. **History** retains the full recorded ID even when the remote history no longer lists that snapshot. The application time is unavailable; snapshot creation time does not substitute for it. Opening the manager performs no remote timestamp fetch.

Startup transfer summaries report the preference and prerequisites, not a claim that a transfer is eligible now. Runtime evidence in `merged-sync.ts` and `s3/s3-backend.ts` permits Git, conditional WebDAV, and R2/S3 with verified conditional writes. `read-check-write-verify` publication is refused for automatic operations. Baseline, matching authoritative include policy, idle ownership, and conflict/secret checks remain mandatory. This corrects the earlier settings reference's manual-only R2/S3 statement without expanding backend authorization.

## Transfer review matrix

| Branch | Review and effect | Freshness / acceptance evidence |
| --- | --- | --- |
| Sync now, empty selection | Warning; no useful transfer | `empty-policy-acceptance.test.ts` |
| Sync now, first sync / empty remote | Existing initial-source decision or reviewed directional transfer; **Choose initial source** returns from the read-only review to the source choices | `sync.test.ts`, `sync-decision.test.ts`, `sync-resolution-ui.test.ts`; selection/policy checks remain |
| Sync now, equal files | Existing no-op or baseline acceptance; not represented as file changes | `sync.test.ts`, `sync-inspection.test.ts` |
| Pull | Remote → local counts and paths; protected loaded session excluded; backup before apply | `sync-mutations.ts`: settings, local hashes, head and baseline rechecked before commit; `recovery-pull-freshness.test.ts`, `local-field-pull-policy.test.ts` |
| Push | Local → remote active snapshot counts and paths; preserve eligible unmanaged content; removals do not erase retained history | `sync-mutations.ts`: fresh interactive before-image, local hashes/settings/baseline rechecked, expected-head publication; `backend-orchestration.test.ts`, `review-feedback.test.ts` |
| Forced Pull/Push | A manager Pull or Push that would discard destination changes offers a read-only comparison or an exact Force confirmation, even without a baseline | Pull backs up local files; Push retains the previous remote version. Force does not bypass freshness, protection, or conditional publication checks; `generated-flat-menus.test.ts`, `foreground-conflicts.test.ts`, `manager-review-safety.test.ts`, `sync-state-revision.test.ts`, `local-field-migration.test.ts` |
| Merge / partial progress | Effective before/after snapshots, local/remote counts, conflicts/withheld groups, backups and publication | Existing scrollable review unless another explicit transfer authorization applies; recheck settings, hashes, state and remote before journal/apply; `merged-sync-confirmation.test.ts`, `partial-directional-progress.test.ts`, `merged-sync-summary.test.ts` |
| Conflicts | Review complete dependency group and separately choose authority | Artifact fingerprint, group versions, baseline, config, owner and head checks; `conflict-confirmation.test.ts`, `conflict-preview.test.ts` |
| Case-variant cleanup | Pull/rollback include the apply engine’s additional top-level alias removals, even when canonical snapshot bytes are unchanged | `apply-review.ts` uses the authoritative apply planner, streams file hashes, records symlink identity without following its target, and rechecks the complete alias set before commit; `transfer-preview.test.ts` covers changed, added, removed, cancelled and symlink aliases plus descriptor cleanup on cancellation. Merge preflight rejects noncanonical changed targets instead of deleting aliases. |
| History rollback | Historical snapshot → local and active remote head; backup and protected-session summary | Settings, local bytes, current head, selected backend/setup and baseline rechecked; `history-confirmation-cancellation.test.ts`, `history-cancellation.test.ts`, `rollback-field-policy.test.ts` |
| Explicit `--yes` | Existing documented review bypass only | Mandatory migration, configured transfer size limits, and other safety checks remain |
| Automatic startup / shutdown | No new modal; existing opt-in, capability, idle, all-or-nothing conflict and secret policies | `automatic-transfer.test.ts`, `startup-check.test.ts`, `backend-orchestration.test.ts` |

TUI Pull and Push show directional counts and safety notes in the confirmation. Exact path rows are available in the read-only **View details** document. Older daemons can send the complete file list as the directional summary; the TUI moves only recognized path groups with verified counts out of that summary, without changing the exact details or the approval requirement. The configured Up and Down actions always select an option; selection-page bindings and the mouse wheel scroll the summary independently. Approval still requires displaying every row of the compact summary; a resize restarts the review. On a terminal too short to show the summary, resize to continue or cancel. RPC and History rollback retain full file lists in their existing confirmation protocols. All changed counts come from effective snapshot differences rather than raw merge decisions. Protected paths, preserved remote files, merged bytes, and withheld paths must be accounted for before rendering. Cancellation performs no transfer; pre-commit preparation may retain recovery evidence. After the commit boundary, existing completion/recovery rules apply instead of promising undo.

## Resource reload after a transfer

If the user accepts the reload prompt after a pull or rollback, `/sync` waits for the daemon job and closes its dialogs before asking Pi to reload. Declining leaves the completed transfer in place without reloading. Reload still waits for session shutdown and daemon cleanup.

RPC and the TUI harness verify this ordering. The native Fedora/tmux flow from [issue #1935](https://github.com/narumiruna/pi-extensions/issues/1935) was not run. To verify it, repeat the issue's loopback WebDAV steps with a temporary agent directory. After accepting reload, check that the progress display closes and the next editor input or `/sync` command works.

## Review boundaries

Manager opening and refresh remain observational and do not contact remote storage. Existing startup/session signals and Kit/custom-interaction disposal own the UI calls. After a review, operations validate the session owner and revalidate mutable inputs before committing. Pi Sync activates `pi_sync_debug` at the session boundary only when the saved Debug mode and session mode allow it. Pi exposes the active tool directly and through codemode; `codemode.mode: "only"` hides the direct declaration and lists the tool in codemode instead. Pi Sync adds no prompt messages or per-turn tool updates. `recheck` does not request UI confirmation. It keeps session and setup revalidation, cancellation, and sanitized read-only results.

## Quiet footer presentation

Sync publishes optional semantic metadata alongside its unchanged raw `sync` status. A compatible footer hides normal standby, including another local monitoring owner, without stopping monitoring or changing election. Pi Statusline owns glyph selection, reason formatting, and visual suppression through the [extension-neutral v1 contract](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-statusline/docs/extension-status-protocol.md). Native footers, RPC observers, and older or absent consumers retain the original readable raw value.

The producer inventory is:

| Source | Existing raw status / branch | Semantic activity |
| --- | --- | --- |
| `continuous-sync.ts` | Waiting for changes; another local owner | `idle` |
| `continuous-sync.ts` | Checking; syncing | `checking`; `working` |
| `continuous-sync.ts` | Scheduled retry; blocked; private-state/settings repair | `retry`; `blocked`, with a safe short reason |
| `startup-check.ts` | `sync ...` | `checking` |
| `sync-queries.ts`; `remote-selection-ui.ts` | Setup and selected-content inspection | `checking` |
| `sync-mutations.ts` | Push; pull | `pushing`; `pulling` |
| `agent-sync.ts` | Model resolution | `resolving` |
| `sync-attention.ts` | Local change; remote change; review | `local-change`; `remote-change`; `review` |
| Status helper, command cleanup, automatic sync, and lifecycle cleanup | Clear; unannotated raw status; Show sync status Off | Withdraw optional metadata; raw behavior stays compatible |

Failure classification stays in Sync. `transient`, `contention`, `stale`, `authentication`, `storage`, `unsafe`, `model`, `budget`, and `unknown` produce `temp`, `busy`, `stale`, `auth`, `storage`, `review`, `model`, `limit`, and `unknown`. Repair uses `repair`. A candidate's exhausted attempt count remains a model block; only the rolling request window uses `limit`. No short label grants permission, resets accounting, or replaces the existing recovery guidance.

The metadata request path is read-only. Publication and snapshot responses use public `sessionManager` identity, not the UI object. Old cleanup must not release a replacement publisher, including a reload with the same session manager. New subscribers request a snapshot after subscribing; late snapshots cannot replace later live activity or withdrawal. Missing or invalid metadata falls back to raw text rather than hiding an unknown state.

## Quiet footer verification

The 2026-11-08 display integration was audited against `docs/extension-conventions.md`, `docs/extension-settings.md`, and `docs/readme-conventions.md`. Producer changes add semantic annotations to existing raw statuses; authorization, scheduler election, request accounting, provider calls, resolver prompts, settings writers, widgets, and notifications remain unchanged. Independent complete-diff and follow-up reviews covered correctness, security, lifecycle, compatibility, regressions, and scope.

Verification evidence:

- Build prerequisites and test compilation passed. The focused Sync, Statusline, public-contract, and Jiti suites passed: 209 files, 3,772 tests, and 19 existing skips. Cases cover every activity/reason, raw fallback, Show sync status, mixed publishers, icons, widths, terminal controls, headless session isolation, reload, disposal, and reentrant updates/cleanup. Reviews produced 25 failing regressions before their fixes; those cases now pass without weaker acceptance criteria or longer test timeouts.
- Separate root `npm run check` and `npm test` gates passed: 942 files, 20,732 tests, 34 existing skips, and no unhandled errors. The fenced-code-aware heading audit passed for all 37 active package READMEs. Biome retained its existing informational advisories.
- `npm run package:pack -- sync` and `npm run package:pack -- statusline` passed. Actual temporary tarballs contained 330 Sync entries and 38 Statusline entries, including public docs and declared source/runtime paths, without tests or plans. Package-owned validators checked exact static and dynamic relative imports across all 82 Sync and three Statusline generated runtime files.
- Finite offline CLI smokes loaded source and extracted packages with Sync alone, Statusline alone, and both together. All six runs exercised lazy help through Pi's Jiti loader, reported zero network attempts and model runs, and shut down with clean EOF. `scripts/smoke-extension-status.mjs` blocks fetch/socket use; the extracted-package fixture supplies declared dependencies and Pi peers from the existing workspace, not a fresh registry installation.

Validation uses canonical temporary paths. The full suite was restarted after review fixes; no path guard, permission check, retry rule, or test deadline was relaxed. Both packages have minor Changesets for the optional public protocol addition; manifests, lockfiles, and historical changelogs were not edited for this change.

Physical-terminal font appearance, live model quality, production backends, a fresh registry install, Windows, and Android remain unverified. A maintainer can inspect marker spacing and distinct transfer/change arrows with the target terminal and font; this is not a new release gate. Live provider/backend checks require their own authorized environment. No publication, version tag, release dispatch, production transfer, or live-provider request was performed.

## Settings wording verification

The 2026-11-08 wording update uses **Autonomous sync**, removes Settings maturity markers at the user's request, and keeps `sync.agentMode`, saved consent, defaults, opt-ins, and risk warnings unchanged. A semantic diff audit checked all 16 changed runtime files against the base plus approved prose substitutions; authorization, settings storage, resolver prompts, cancellation, disposal, session replacement, and shutdown logic are unchanged. Review followed `docs/extension-conventions.md`, `docs/extension-settings.md`, and `docs/readme-conventions.md`, plus the skill editing rules. An independent complete-diff review found no issues.

Verification evidence:

- Root `npm run check` and `npm test` passed: 935 test files, 20,528 passed tests, 34 existing skips, and no unhandled errors.
- The focused Pi Sync suite passed: 185 files, 3,293 passed tests, and 19 existing skips. Cases cover all four Settings descriptions, TUI/RPC consent, cancellation, the RPC Done exit without authorization, durable saves and failure recovery, Continuous sync dependencies, non-default keys, narrow rendering, and current/legacy documentation anchors.
- A fenced-code-aware heading audit passed for all 37 package READMEs. Legacy fragment aliases were verified in the README and authoritative settings reference.
- `npm run package:pack -- sync` and an actual temporary tarball inspection passed: 330 entries include the runtime, source, docs, skill, license, and changelog, without tests or repository plans.

The first direct-Vitest run used a symlinked macOS temporary path and triggered existing alias-path safety checks; the successful focused run used the canonical temporary root, as the root runner does. New RPC choice assertions were corrected to include Kit's existing Done exit, and both consent flows now test that exit. No runtime safety check or acceptance criterion was relaxed. Later full-suite command-level rechecks exceeded the harness's 300-second command limit. A background full-suite recheck hit the readiness watchdog in the unchanged `test/packed-publish-native.test.ts`; that file passed separately. The final full-suite recheck uses a managed background runner without changing per-test limits. Biome reports existing schema-version and unrelated lint advisories; its gates pass without changing repository tooling.

Physical-terminal appearance, rendered Markdown fragment navigation, live model quality, production backends, Windows, and Android were not newly verified. A maintainer needs the relevant terminal/platform and a separately authorized provider/backend environment to check those paths before claiming new coverage. These are not additional gates for this wording-only change; normal CI and explicit publication approval still apply. No live-provider request, production transfer, publication, tag, or release workflow was performed.
