# Ownership and safety contract

This package owns the existing Pi Sync engine and a root-bound local service. Process lifetime is not permission to transfer files or invoke a model. The current implementation is under development; this document does not establish release readiness.

## Boundaries

```mermaid
flowchart LR
    Pi[Pi presentation and live session] -->|Authenticated local protocol| API[Daemon API]
    API --> Jobs[Serialized jobs]
    Jobs --> Engine[Existing synchronization engine]
    Engine --> Files[Selected files and recovery journals]
    Engine --> Backend[Git WebDAV S3 R2]
    Engine --> Resolver[Isolated resolver]
    Engine -->|Acquire and acknowledge release| PiQueue[Participating Pi mutation queues]
```

`src/index.ts` exposes the lightweight IPC client, wire types, and hashes. Its startup graph includes owner lookup, authenticated IPC, launch checks, and session presence, but excludes the service, backend, watcher, and model runtime. Diagnostics and recovery load their implementations when called. Foreground recovery reserves its one attempt before loading, then rechecks the original job, participant, and root before requesting a stop.

The client loads paged review code only for an exact review offer with an opted-in presenter. It rechecks the participant and callback before presentation, page requests, and the final decision. Cancellation and load failure do not approve the offer. Legacy review callback handling does not load the exact-offer implementation.

The CLI loads the launcher only for `start` or `restart`, and the status inspector only for `status`. `serve` keeps the existing build check, readiness messages, and authenticated owner publication. `src/engine-service.ts` dispatches a closed operation set, and `src/engine/host.ts` defines the engine's process boundary. The daemon never imports another extension or loads user extensions.

`@narumitw/pi-sync-daemon` is a non-extension library and Node service in `packages/pi-sync-daemon/`, with `pi-sync-daemon` as its executable. The `pi-` prefix identifies its Pi Sync scope; it does not declare `pi.extensions`. The rename preserves existing IPC namespaces, authorization digests, and settings/state formats. The Pi client retains its own UI, commands, and status protocol.

## Authoritative documents

| Document | Writer | Coordination and recovery |
| --- | --- | --- |
| `pi-sync.json` and compatible legacy configuration | Daemon settings writer | Existing complete read/validate/update queue, cross-process config lock, private same-directory replacement, exact source identity/bytes check |
| `settings.json` selected by synchronization | Daemon apply transaction; Pi core remains an independent writer | Participating public file queues plus the actual Pi settings-file lock; revalidate preimages inside ownership |
| Selected settings/resources/sessions | Daemon apply transaction; tools/editors remain independent writers | Public client queue reservations, protected-session union, original preimages/backups/journals |
| `pi-sync/`, legacy `.pisync/` | Existing engine state writer in daemon | Existing operation lock, explicit migration guard, journal recovery; no automatic destructive migration |
| IPC identity/client ledger | Local server | Private root-bound namespace; atomic identity publication; ambiguous and orderly retired live sessions survive restart |
| `pi-sync/daemon.json` | Daemon consent owner | Bounded private atomic publication in one event-loop turn; exact policy/config/binding checks after review; interactive binding changes durably revoke prior unattended grants |
| `auth.json`, `models.json` | Public Pi SDK APIs only | No private credential parsing or parent credential copying; settle SDK credential writes before exit |

Read-only display state is not a second settings writer. A client proposes a validated new document with the exact source fingerprint; the authoritative writer checks the fingerprint under its settings lock. A stale editor must reopen rather than merge a stale approval automatically. Invalid existing JSON remains intact. Unknown fields remain in the proposed source clone.

### Reviewed ignore policy changes (activation candidate)

For a missing default on Linux, macOS, or Windows, create exclusively and retain an interruption record until the starter bytes are flushed and verified. Use a verified held directory where it can address child files. Otherwise verify the canonical directory and file identities around path-based operations. Those checks cannot make paths atomic against unrelated directory replacements. Windows does not flush the directory through Node; macOS only does so when supported by the filesystem. This fallback does not promise physical power-loss durability. If creation is unavailable, return the path, starter rules, and retry guidance; incomplete creation keeps its recovery evidence and does not commit settings. An existing valid source is reused. A preview of absent rules cannot authorize an operation.

Opening Settings can show an existing rule file path without reading or writing the rules. The daemon rejects `ignore.save`: Node does not provide an atomic rename conditional on the destination still matching the reviewed file. The daemon's locks do not extend to external editors. `ignore.read` checks reported live session files by device and inode so aliases cannot expose session text as rules.

### Local ignore migration deferral

`ignore.migration-offer` and `ignore.migration-defer` require a current attached TUI client. The read returns an opaque token only for the requested active legacy setup without a deferral. Opening or dismissing a prompt does not persist a choice. An explicit decline must present the same setup and token, which binds the active document's path, file identity, and bytes to the migration version. Reading `ignore.capabilities` only reports service support; it does not migrate or authorize anything. None of these operations pause the monitor, take the sync lock, contact a backend, or change settings or rules.

The local settings queue orders both operations. A read checks the active document under the cross-process config lock when settings or a writer lock are present. A decline always holds that lock. Before publishing a decline, the daemon rechecks the source and client and exclusively creates an empty private marker in the canonical root. This serializes cooperating writers; it is an optimistic check, not an atomic comparison against external editors or parent-directory replacement. Existing markers must be regular, private, single-link, and empty; unsafe paths are not overwritten. The marker name is denied by the snapshot path policy and stores only a hash of the setup name and migration version. Declining applies to that name on this device, including across settings edits and daemon restarts. Success waits for the file flush and, on POSIX, the root directory flush. Once created, the marker stays in place if its durability is uncertain; the operation reports the failure without modifying settings or removing the marker.

### Operational policy binding (activation candidate)

Settings versions 8 and 9 remain readable without retired ignore-file fields. The daemon stops at retired settings, snapshots, or pending recovery rather than running them as a different policy.

## Context inventory

| Former Pi dependency | Engine host boundary | Source |
| --- | --- | --- |
| `getAgentDir()` | Explicit canonical service root | `engine/host.ts`, `engine/snapshot/session-paths.ts` |
| `ctx.cwd`, session directory/current session | Plain client facts, generation-bound getters | `protocol.ts`, `service-host.ts` |
| `ctx.isIdle()` | Current participating-client facts, not a captured Pi context | `service-host.ts` |
| Protected sessions and missing-settings guard | All live client PIDs, including retired clients; separate from active participation | `server.ts`, `service-host.ts` |
| `ctx.ui.notify`, status | Bounded events | `server.ts`, `service-host.ts` |
| Confirm/select/exact merge review | Job-bound callbacks; revalidation after response; directional TUI review sends compact summary lines and the full path list as separate fields | `service-host.ts`, `engine/ui/transfer-review.ts` |
| Reload | Explicit client callback after the existing user confirmation | `engine/sync/sync-mutations.ts` |
| `ctx.model`, `modelRegistry.streamSimple` | Explicit selected model identity/signature; independent public SDK runtime | `model-signature.ts`, `resolver-host.ts` |
| `withFileMutationQueue` | Participating Pi queue grants plus daemon-local queue | `service-host.ts`, Pi adapter `daemon/apply-gate.ts` |

Diagnostic and remote-status `notify` events set `layout: "report"`. The engine sanitizes values before it adds line breaks. The Pi client preserves those breaks and sanitizes each line before display; unmarked notifications keep the single-line default.

Terminal formatting utilities are not interactive components. No daemon-owned menu, editor, or Pi custom UI is permitted. Exact review content stays data until the client renders it with its original UI and sanitization rules.

## Read-only file comparisons

A live TUI client starts a comparison with `connection.run("diff.review", { setup }, signal)`. Omit
`setup` to resolve the active setup. A caller that has already reviewed the active setup can pass
`{ setup, fingerprint }`; the daemon checks the name and `syncCheckConfigFingerprint` before any
storage read. The legacy `diff` operation stays available and returns only a summary, including for
RPC clients. Older daemons may reject the new operation; a caller must not silently retry with a
less restrictive setup check.

`DiffReviewInventory` is either a review ID, summary lines, and a catalog of opaque row IDs, raw paths,
and statuses, or an `unavailable` notice. When retention or catalog limits prevent previews, the
notice includes a bounded legacy-style summary when available. The public
`parseDiffReviewInventory()` validates data read with the general `run()` API. Paths and text are
untrusted display input; the caller must sanitize them for its renderer without changing row IDs.
`readDiffReview(id, fileId, signal)` returns `DiffReviewPreview`: one local-minus/remote-plus unified
patch, an explicit notice, or `stale`. Neither side is a proposed transfer. Only an active TUI client
can use the review API. The comparison honors the existing snapshot selection and portable field
rules; session and other JSONL bodies, binary or unsupported UTF-8, and settings bodies with
mismatched local-field policies are not served. Review does not apply, publish, or modify snapshots.
Backend reads may still use the backend's private cache.

The inventory job ends before the UI chooses a file. Preview and `closeDiffReview(id, signal)` use
separate bounded request/reply calls, not the job queue or callback ledger. A preview only reads the
captured row and revalidates the attached owner, generation, and current setup; it does not read a
path from the request or recapture the pair. No patch is copied into job results, events, or debug
records. Acknowledged close is idempotent. Cancellation of the capture, owner loss, replacement,
shutdown, and expiry release the in-memory data; clients should close the review when leaving it.
A session binding change invalidates reviews even when the client generation stays the same. A
failed facts update must not leave a provisional review readable under the restored binding. If the
client loses the binding update acknowledgement, it waits for a confirmed binding before another
preview request. After a failed pause, only a still-active connection can start fresh preview requests. If the client
cannot confirm the capture outcome, it directs the user to reload and reconcile instead of retrying
on the same connection.

The capture has a 30-second time limit. Both local scan scopes enforce entry, file, byte, and path
depth budgets. A root file has depth one. A bounded scan can skip a missing optional path only at
discovery. If a discovered path disappears during traversal or reading, the scan refuses the
capture without returning a partial comparison. An agent-directory scan uses a separate fixed
settings limit to determine the session root; it counts selected settings content once. A review
limits selected bytes to 64 MiB and paths to 64 segments. Before remote policy filtering, WebDAV
and S3 limit both the downloaded gzip
artifact and its decompressed JSON to 64 MiB each. A review requires the artifact without extra HTTP
content encoding so it can bound the response bytes. Git checks the validated manifest's total file
size against 64 MiB before reading blobs from its cache. This does not limit what Git fetches or
stores. A capture refusal returns `unavailable` without rerunning the legacy summary. Legacy `diff`
and transfers keep their original limits.

The catalog has at most 1,024 rows and 256 KiB of encoded metadata. A client/generation retains at
most one review for two minutes. The daemon budgets 8 MiB per review and 32 MiB in total, with at
most four preview reads in progress and one per owner. Preview accepts at most 64 KiB per side and limits line edit work to one
million cells, output to 128 KiB or 2,000 lines, and requests to five seconds. Limits return notices
instead of partial patches.

## Decision and failure matrix

| Branch/equivalence class | Required outcome | Verification |
| --- | --- | --- |
| First client / simultaneous clients | Canonical root startup lock; one lifetime owner; readiness identity matches version/root/instance | Process singleton tests |
| Distinct canonical roots / root aliases | Independent owners / same canonical owner | Server and process tests |
| Existing healthy identity | Connect; do not spawn | Handshake tests |
| Existing live but unreachable owner | Refuse a second owner | Startup failure tests |
| Dead known owner / another instance endpoint / replaced endpoint or ancestor | Use a fresh private instance namespace / leave old entries intact / retire the current namespace and retain unknown entries before Node closes | Endpoint tests |
| Incompatible version/root/instance/token | Reject before any operation | Protocol tests |
| Same operation ID, identical input | Return existing result; never redispatch | Replay tests |
| Same ID, changed input / expired result | Refuse; reconcile existing journal | Replay/eviction tests |
| Cancel before submit / queued / waiting for review | Tombstone / abort before dispatch / abort UI callback | Cancellation tests |
| Cancel or detach after commit | Finish existing journal/publication bookkeeping, not a second publication | Recovery tests |
| File comparison in TUI / RPC or older client | Only TUI may capture a review; legacy `diff` stays metadata-only; patch reads never occupy the job queue | Diff review and loopback tests |
| Remote artifact, JSON, or Git manifest payload total exceeds review cap | Refuse capture without a legacy reread; leave transfer limits and Git fetch behavior unchanged | Remote snapshot bounds tests |
| Foreign, expired, cancelled, released, replaced, or changed-setup file review | No patch; do not recapture automatically or expose body data in an error | Diff review ownership, setup, limit, and cancellation tests |
| Active sessions in two clients | Protect their union, including alternate session roots | Multi-client apply tests |
| Lost connection with live PID / timeout | Retain protection and queue uncertainty; not proof of exit | Ambiguous-disconnection tests |
| Confirmed daemon exit | Release quarantined Pi grants only after ESRCH | Apply-gate tests |
| Busy participating client / changed generation | Stop or refuse automatic work; invalidate stale approval | Lifecycle tests |
| Manual directional command / remote-selection decision across IPC | Restore the typed decision for command and recovery routing; preserve the existing resolution menu | Actual daemon error-routing tests |
| Manager Push or Pull / destination conflict | Return a conflict without writing, including before the first accepted baseline. A fresh Force preview and explicit approval precede replacement. Pull keeps a verified local backup; Push preserves the previous remote head | Manager route, restore point and directional IPC tests |
| Manager transfer / unconfirmed queue release | Drain the original job with a bounded cleanup deadline; do not dispatch queued jobs after quarantine; allow an authenticated stop only for an eligible terminal job with no other active work | Queue failure and foreground stop tests |
| Foreground replacement / pre-write proof or verified result | Verify the same owner's exit even if its stop reply is lost; recheck the checkpoint before one continuation, or return the verified result without writing again; preserve uncertain evidence | Recovery and replay tests |
| Pi edit/write during apply, inside or outside the agent root | Hold the actual public Pi queue; recheck preimages | Real `createEditTool` race tests |
| Reviewed external session destination / different peer session roots | Reserve every participant's canonical target queues; do not restrict coordination to its current roots | Actual two-client Pi RPC pull tests |
| Client joins during queue grant, apply, or release | Delay attach publication through the full reservation lifetime; include the new client in the next batch | Admission tests for print, JSON, and RPC clients, nested writes, cancellation, shutdown, and hook re-entry |
| Pi core settings update, existing file | Share its `proper-lockfile` file lock | Settings writer race tests |
| Missing `settings.json` with a live Pi | Refuse creation; Pi's missing-file branch does not reread after lock | Missing-settings contract test |
| Arbitrary unregistered writer | Existing optimistic checks only; no universal filesystem CAS claim | Existing snapshot race suites and documented limitation |
| No authorized model / parent-only provider | Resolver unavailable; no fallback model or extension loading | Resolver-host tests |
| Different serialized model definition, including key order | Resolver unavailable; preserve conflict and legacy request-budget identity | Signature and provider tests |
| Missing independent credentials | Public SDK failure; no parent-runtime key extraction | Synthetic resolver tests |
| No resolver request / cancellation after credential runtime creation | Metadata uses memory credentials without auth refresh / settle already-started SDK credential writes before releasing owner | Resolver lifecycle tests |
| Model output / stale candidate / refusal | Candidate only / revalidate all evidence / retain budget and refusal policy | Existing agent suites |
| No registered live PID and no valid active-setup after-exit grant / explicit CLI start without clients | Fixed 30-second grace, then quiesce and drain before safe exit; no final sync or inference | Lifecycle timer and process tests |
| Registered live PID, including passive, disconnected, publishing, or retired clients / uncertain PID probe | Retain lifetime and session protection; detach or heartbeat loss is not proof of exit | Live-PID and lifecycle tests |
| Client arrives during grace or quiescing, before final closing boundary | Cancel automatic exit; preserve one owner through admission | Admission and reattachment race tests |
| Valid active-setup grant / temporarily unavailable provider or backend | Retain lifetime under existing consent, fingerprint, and binding rules; no new work permission or availability probe | Consent and monitor tests |
| Uncertain consent publication, failed revocation, or cleanup failure | Stay paused; retain evidence and repair/revoke before explicit restart, without restoring an older grant | Consent failure and shutdown tests |
| Recognized closing owner / next eligible interactive client | Bounded cancellable wait; prove old-owner exit before singleton replacement; passive clients never launch | Closing-owner startup tests |
| Print/JSON, no existing service / existing service | No launch / passive protection and automatic-work pause; never an implicit unattended grant | Bootstrap and actual-session-facts tests |
| Orderly exit / ambiguous disconnection / replacement handoff | Retain live-PID file protection without active participation / pause and retain protection / require matching published successor | Server, handoff, and native post-exit model tests |
| Config/model/consent changes during unattended review | Reject before publication, preserving new data | Consent tests |
| Interactive model/cwd/session-root changes after grant | Durably revoke older grants; reverting or restarting does not restore permission | Consent restart tests |
| Legacy continuous/agent options Off | Remain Off; service lifetime does not change policy | Policy regression suites |
| Validated foreground sync for the active setup | Retry a persistent Continuous block once without resetting calls or candidate attempts | Actual Pi RPC authentication-repair test; typed-failure accounting tests |
| Other setup / cancelled or replaced origin / disabled policy / shutdown | Never force an unrelated or stale retry; retain intent while only busy | Monitor lifecycle and setup-scope tests |

The source-linked matrix is the audit contract, not a list of already completed checks. The implementation plan records actual results separately.

## Automatic service lifetime

The daemon owns lifetime for one canonical agent directory and its registered client PIDs, not every Pi process on the machine. Live disconnected, passive, publishing, and orderly retired clients count. `/reload`, `/new`, fork, and resume do not close the shared owner while their Pi process remains alive. An empty participant list, detach, transport failure, or heartbeat timeout is not proof of process exit.

When no registered live PID remains and no valid explicit after-exit grant covers the active setup, start a fixed 30-second grace period. The same policy applies to a service explicitly started without clients. A client arriving before the final closing boundary cancels automatic exit. Grants for other setups, revoked grants, and stale fingerprints do not preserve lifetime. Temporary provider or backend unavailability does not itself revoke a valid grant. Lifetime checks reuse existing consent authority without calling a model, contacting a provider or storage, executing credential commands, or changing authorization. No setting, environment variable, or keep-alive flag controls this policy.

After grace, stop new automatic work and cancel cancellable work. Drain foreground and monitor work, committed writes, admission, queue-release acknowledgements, peer persistence, and owned callbacks before endpoint and owner-lock release. Do not add a closing sync or model request. Preserve journals, backups, request accounting, and existing transfer permissions. Recheck liveness, consent, generation, and ownership after asynchronous reads or drains; the final admission boundary must let an earlier queued attach win and make a later attach observe closing. Cleanup failure is not successful exit.

After quiescence, the authenticated final fence returns `RemoteError.name = "DaemonStoppingError"` to rejected admissions and handshakes on the existing version-1 protocol. `ensureDaemon()` recognizes this idle-stop error and waits at most 30 seconds for the recorded PID to exit before singleton startup. The lightweight public `waitForDaemonExit(identity, signal)` helper provides the same cancellable process-exit check for an attach race; it never kills the owner or treats lost contact as exit. Pi Sync retries only an unpublished connection, at most once, and does not replay submitted operations. A rejected first attach preserves this stopping error after local disposal when no callbacks or prior attachment can own grants; a failed cleanup transport remains available as the error cause. Other combined attach and cleanup failures remain aggregate errors and do not authorize a retry. `DaemonConnection.attach(signal)` cancels queued admission without stopping the shared owner; the signal does not own the established connection's lifetime. The next eligible interactive client or explicit command may start after proven owner exit. An incompatible identity, uncertain ownership, or unreachable live owner still fails closed. Print/JSON never launch a service. Manual stop and restart retain explicit behavior. Authorization uncertainty and failed revocation remain paused, not cleared by an implicit restart that could restore an older persisted grant.

A later command can reconnect after a cancelled or failed unpublished attach. First, Pi Sync confirms the old connection's detach and drain, then releases its local queue grants. It uses a fresh client ID and generation for the next connection. Daemon retirement records stay intact, so late requests cannot revive the old attempt. Failed cleanup blocks a new identity and operation; it does not release uncertain grants. A cancelled or submitted operation is never replayed by ordinary contact recovery. The manager's foreground queue recovery is a separate bounded path tied to the original action: only a daemon-confirmed pre-write failure and a fresh matching transfer checkpoint permit one new non-forced attempt. New manager requests send an explicit conflict or reviewed Force intent. The daemon checks destination changes against the accepted baseline inside the operation lock. Only a confirmed pre-write content conflict offers Force; a Force review authorizes only its exact candidate and is never replayed after queue recovery.

Reattachment is ordered with facts updates. If reattachment fails, cancellation releases a model-binding callback that is still waiting for its turn. A callback that already started must finish its work and recheck ownership before returning a binding.

### Recovering expired contact

A running daemon can expire a Pi session's heartbeat after a computer sleeps. A
cleanup poll still returns callbacks and job results. Its optional version-1
`contact` field distinguishes `expired` from `active` and `inactive`. Only a
heartbeat expired by this daemon instance gets `expired`. A facts update from
the matching expired client returns `ClientContactExpiredError`. An older
service can omit `contact`, which does not authorize repair.

`DaemonConnection.resumeContact()` sends the same client's current facts to
the authenticated owner with `resume-contact`. The daemon retains the existing
participant, protects the live session, and fences publication with the same
admission gate used by attach. Deliberate pauses, handoffs, retired identities,
and peers loaded from disk are not eligible. Cleanup polling stays available
while admission waits. Unknown work outcomes and unconfirmed queue releases
block repair. Pi Sync supplies non-ready, busy facts during admission, then
publishes fresh facts after confirmation. The binding and consent checks still
apply. A failed or uncertain repair does not start a replacement owner, release
uncertain grants, or resubmit work.

### Read-only configured startup

An attached interactive client can become ready without joining the foreground job queue when the daemon can confirm that no recovery is needed. If another client is in a human review, the owner requires exact evidence of that job's live operation lock and the same pending uncommitted review. It queues initialization if ready publication would invalidate the review's participant generation. Active writes, open reservations, uncertain ownership, pending recovery, and unsupported settings/state layouts also use queued initialization. The owner rechecks settings, consent, recovery, and participant evidence after the ledger write and before exposing ready facts. Pi tries the fast path only with active contact and no pending or uncertain contact repair. Pi orders bootstrap with facts publication and samples facts when each update starts, so an older snapshot cannot overwrite confirmed readiness. If contact changes after the daemon accepts readiness, a current client with a confirmed reply keeps readiness without treating it as proof of active contact. If the reply is lost or its session is no longer current, Pi stops using that connection and drains and retires the original participant. Retirement stops it from authorizing work and keeps PID-based file protection. Unconfirmed cleanup retains recovery evidence; Pi does not retry the bootstrap or publish facts from the old session. Use the [daemon CLI recovery guide](../../pi-sync/docs/daemon-migration.md#recover-from-uncertain-daemon-cleanup) if the client has retired and cannot run `/sync daemon recover`. Attach admission still waits for an active file reservation. This is not an atomic guarantee against external filesystem changes; later transfers keep their fresh checks.

### Local transport and ledger writes

An owner that advertises `stateWait` in its attach reply supports one cancellable `state-wait` request per client. It returns events, the complete pending callback set, contact state, and terminal job IDs. The client fetches each terminal result once. A separate per-participant revision wakes the waiter on changes even if no event was emitted. Idle waits return at the heartbeat interval. If more jobs are still waiting locally than fit in a request, the client rotates through the IDs. A failed observation does not cancel a submitted job. After three consecutive failures, the client polls the original job ID for its result. Older peers use the existing polling routes. If either path cannot find the result of a submitted job, the client treats the outcome as uncertain before it requests cancellation. A cancellation acknowledgement does not prove that an absent job never ran. The client blocks new jobs and contact repair until it is disposed. It still drains queue-release callbacks, and the caller must reconcile the original outcome before retrying.

A facts update skips a ledger rewrite only after the serialized writer confirms that the same ledger image was already published. A queued or failed attempt is not evidence of publication. The update still confirms contact, checks ownership, and runs the monitor hook. Changed facts, including busy state and live-session protection, retain the existing acknowledgment and persistence boundaries.

A client with a paged review presenter can opt into on-demand exact details at attach. The client can cancel before fetching any page. For these paged reviews, approval requires the verified exact details for the same pending offer. The owner binds the offer to the client generation and callback/job, and consumes it once. Without support on both sides, the client receives the existing eager review.

## Repository lifetime smoke

After the repository build, run the standalone real-clock smoke from the repository root. It loads the built package directory through real Pi RPC, tests no-client CLI exit and last-Pi exit, restarts through the next eligible Pi, and retains an explicitly reviewed grant beyond the grace period. It uses only owned loopback provider/storage fixtures and preserves recovery bytes. It takes about two minutes; it is not a Vitest case.

```sh
npm exec -- tsc -p tsconfig.test.json
cp -R packages/pi-sync/test/fixtures node_modules/.cache/pi-extensions-test/packages/pi-sync/test/
node node_modules/.cache/pi-extensions-test/packages/pi-sync/test/idle-exit-cli-smoke.js
```

Do not rebuild while a smoke-owned daemon is running. Linux containers need an init process to reap detached children. This smoke does not verify native Windows behavior, terminal logout, physical power loss, or real-data cutover.

### Backend observations and publication

Git can read the head and its snapshot from one fresh observation for scoped callers that retain later apply and publication checks. Independent reads of a snapshot still verify reachability from a fresh head. The cache reuses validated manifest and tree data for the exact commit, not the mutable branch revision. Snapshot validation reuses a verified checksum only for the same exact encoded payload and digest; path, selection, manifest, and pointer checks still run.

S3 and WebDAV encode an owned publication image while checking remote conditional support. Neither stages or publishes the snapshot before the probe and cleanup succeed. Conditional checks still run on every publication; WebDAV tries the target collection first, then creates missing ancestors as needed.

## Package upgrades

Authenticated `hello` reports the daemon version separately from the wire version. The optional build ID hashes the ordered compiled engine files, is captured at module load, and identifies rather than orders builds of the same version. The bundled daemon copies the standalone build ID. `prefixedLifecycleLog: true` identifies owners that write `pi-sync-lifecycle.log`; when absent, `status` reports the legacy `lifecycle.log` path. Only an older compatible owner advertising `upgradeStop: 1` can be automatically stopped for an update. Explicit CLI `restart` can also replace a same-version owner, refuses a newer owner, and is the only replacement route that may send a generic `stop` to an authenticated legacy owner.

The launcher serializes replacement under the canonical root startup lock. It verifies installed metadata and reads consent under the state migration guard, releasing that guard before IPC. The launcher publishes a private token-free exit record before stopping the owner. The guarded owner validates that record, the exact published identity, and its activity and consent again at the final admission boundary. It fences new submissions in the same turn it accepts the stop. Active work or review returns a confirmed deferral without changing ownership; uncertain consent or cleanup blocks replacement. Only a verified deferral tied to the same owner and record clears the record without verifying exit. A lost response or cancellation does not.

Before starting a successor, verify that the recorded PID exited, that the old identity and lifetime lock were released, and that no retained after-exit grant exists. The record includes the PID and, where available, a verified Linux process birth marker. For a marked owner, `ESRCH` confirms absence only in the recorded PID namespace. A PID-only record still requires `ESRCH`. Concurrent callers can resume the same pending exit even if its socket or identity file is gone. They cannot start a replacement for an unreachable live owner. The launcher gives the child up to 60 seconds to confirm bootstrap and starts a separate 15-second readiness deadline only when the child reports it is booting. The child verifies the expected build before that report; the launcher checks the published identity and authenticated build after readiness. The initiating Pi reports success after attachment. Inspection can repair contact with an already attached owner but does not start a service.

If the same guarded owner defers or blocks an upgrade, the Pi client can send `protect-session` to that authenticated owner. Under the same admission fence as attachment, the daemon records the live PID and session file as protection only. This does not change the active participant generation, request a queue grant, or authorize a job. Protection remains until the PID exits, including across daemon restart. A legacy owner does not support this request; Pi uses its existing protection-only attachment with no ready, UI, or model capability.

For a blocked pending upgrade, `repair-upgrade` checks exit under the startup and owner locks.
It revokes retained unattended grants under the state migration guard on all platforms. On
non-Windows platforms, it also syncs the consent directory before archiving the upgrade barrier.
Consent storage reserves one byte per retained grant so that revocation fits even for compact JSON
at the old size limit. Repair reuses the same private archive if interrupted. Normal startup
cannot clear an incomplete repair. The command does not start the daemon. Clean shutdowns still
clear the barrier without manual repair.

## Cross-process apply protocol

A Pi publishes a private, canonical-root presence record before it uses sync settings or IPC. Presence does not join the daemon's participant set, hold it alive, or grant transfer authority. The SDK can open or write a session before the initial `session_start` hook; the new protection starts after that hook registers it. The before-switch hook protects the old and known destination files before the SDK opens the latter. New and fork can start with an unknown destination: protect the session directory until the shutdown event supplies a destination or the same runtime reloads. Confirmed replacement republishes the new path without dropping the old path before handoff; ambiguous lifecycle states and live retired PIDs keep their protection.

The writer starts a local mutation phase by atomically publishing a root-bound intent, then re-reads presence to reject overlapping files, parent paths, and pending directories. Pi publishes its presence before it checks the intent and waits for an earlier writer to finish. The wait honors cancellation, but elapsed time does not release a live writer. A publication therefore precedes the writer's scan, or the Pi cannot finish the protected startup or transition while that writer can still modify the path. Both sides validate the private directory identity. Readers reject unsafe records; only verified process exit makes a stale record reclaimable. Timeout is not exit evidence. The process that owns the daemon is the only publisher of writer intent.

State access and operation locks precede participant admission and queue grants. Acquire writer intent after the necessary peer and daemon-local file queues and release it before waiting on another queue, an IPC callback, user input, or remote I/O. Under intent, recheck local merge authorization before changing a file. Acquire intent before switching the journal from removal to installation; refusing intent must not invalidate recovery for a path that is still absent. Preflight does not create missing parents. Create and flush each missing parent inside the guarded write phase; stop before the next directory when cancellation or ownership changes. The check also covers live-file installation and removal, including merge and recovery. Review still uses the known protected paths to skip those files; a late conflict does not silently shrink the reviewed apply. A remove-to-install gap can leave an interrupted transaction: a newly protected path blocks installation and rollback until recovery can verify it. Stage files and private backups are not live session files. Old builds and other writers without presence records do not provide this coverage.

Acquire target queues in deterministic client-ID and canonical-target order. Each reservation has a job-bound ID and the peer's session generation. The client holds Pi's public queues until the daemon acknowledges completion with a `queue-release` callback. Release uses the reservation ID even if the grant response was lost. A cancelled UI callback does not release an acquired grant. If IPC disappears, hold the grant until explicit release or proof that its daemon process exited. A timeout is not such proof.

Batch reservations cover the transaction, not only each rename. `Execution.withParticipants()` fences attach publication from the peer snapshot through every grant, nested write, and acknowledged release. Nested reservations share that fence instead of reacquiring it. An attach queued behind an apply cannot finish startup until the reservation ends; the next batch includes that client. Cancelled waiters cannot publish later, and shutdown drains admission. Attach and protection-only requests have no idle request timeout: a legitimate long apply must not let startup escape the fence. Transport disconnection cancels queued admission, and the Pi adapter pauses or disposes its partial connection without waiting for attach to finish. Other local requests retain their timeout. Monitoring hooks run outside the fence because they can await a queued background reservation.

When Pi successfully releases a queue, `DaemonConnection` can resend the same
`answer` after a transient local transport failure. It does not rerun the
release callback, replay the job, or switch owners. The original daemon
queue deadline and admission fence stay in force. A newer poll that no longer
lists the callback, or a stale-answer rejection, ends delivery without
proving that the job succeeded. Explicit release failures are not retried.
If the connection reaches its callback history limit, it blocks new work but
still drains pending queue releases. It keeps their completed IDs only until
a newer daemon snapshot no longer lists them.
The optional local `queueRelease` observer reports delivery activity only;
there is no v1 wire change.

Nested writes retain the transaction's queue ownership. Validate paths and canonical parents before reservation and recheck session protection and preimages after every await that can change them. The daemon's own Pi queue alone is insufficient.

A queue grant coordinates access; it does not authorize a filesystem write. The engine owns destination selection, transfer review, path preflight, and session protection. A reviewed session destination can be outside the agent directory and every participant's current session root. Each client must reserve those bounded absolute canonical targets without imposing a second current-root policy. Otherwise a directional root transition or a peer with a different session root can block an otherwise valid transfer.

Pi core's settings storage has separate existing-file and missing-file branches (`FileSettingsStorage.withLock()` in the installed SDK). Existing files lock before reading. Missing files compute the update before acquiring the file lock and do not reread afterward. Therefore creation with live Pi clients is refused, rather than claiming that the shared lock repairs this branch.

These guarantees cover cooperating registered clients. Unregistered old Pi versions, external editors, shell commands, and arbitrary extensions remain independent writers. Preserve conservative preimage checks, recovery evidence, and explicit upgrade preconditions.

### Agent-directory recovery evidence

Directional apply does not rewrite an independent regular file when its exact spelling and bytes already match. It keeps the same target queue and verifies the omitted file before accepting the result. An intervening edit blocks acceptance; rollback journals cover only actual mutations. These checks do not reserve the filesystem against unrelated writers.

Version 10 journals use unique workspace slots. Scratch files get separate unique slots in private directories on the destination filesystem. Recovery reads only the names that the durable journal or scratch record identifies. A failed publication can leave unrecorded objects, but it cannot block a new slot or authorize deleting the old one. The synced path policy excludes these private objects. Older journals keep their exact paths and identity checks; an upgrade does not adopt unrecorded data.

Retired rule-file creation and adoption markers, and private journal formats bound to the retired policy, are recovery barriers. Leave those records and their backups intact; use the compatible client and daemon with the original setup.

A merge journal can be retired when its recorded commit is already the accepted baseline, even if the remote policy has changed. This does not apply files from the newer head. The prepared ignore-policy merge engine also supports an archive-only review for a pending journal whose original remote head and accepted baseline still match. Directional force cannot skip that recovery. The review can keep newer local edits and archive the journal without changing the backup, the baseline, or the remote. Before retiring an inactive journal without review, recovery checks the baseline and policy, takes a fresh local snapshot, and rechecks the remote head. After archive-only approval, it checks the baseline and policy before the final remote read and rechecks session ownership before archiving. The operation lock orders daemon work but cannot make these reads atomic with external editors or remote writers. If the evidence is uncertain, recovery leaves the journal in place.

On macOS, setting a modification time earlier than a file's creation time can also move its creation time back. Before recording an empty scratch file's identity, recovery sets and flushes the backup's timestamps on that file. It reapplies the same timestamps after copying the bytes, then verifies the recorded identity and content before installation.

An identity that must survive edits uses the filesystem device, inode, and creation time. A change timestamp is not creation time: libuv's Unix stat fallback can report `ctime` as `birthtimeNs`, and Linux `statx` can report zero when birth time is absent. With equal positive timestamps on Linux or Android, the engine rechecks the object with synchronous `lstat` and looks for a same-device ancestor with a distinct birth time. These calls share libuv's synchronous `statx` path, which disables itself after falling back. If the engine cannot verify creation time, it stops before an action that needs durable identity. Atomic unlink and empty-directory removal do not need that proof. No identity check makes path-based operations atomic with respect to unrelated writers.

On Windows, NTFS can change a file's creation time when recovery renames it to a recently deleted name. An installed recovery vacancy can therefore match the recorded device and file ID when its exact restored bytes and original spelling also match. This exception applies only to the installed file. Recovery stages, removal ownership, and observations before rename retain their complete identity checks. Journal formats do not change, and a different file ID or changed content still blocks recovery.

## Explicit Continuous retry

Validated `/sync sync` and manager **Sync now** requests record the requesting client's last target setup. Startup transfers, status reads, and separate refusal retries do not set this intent. Keep intents separate across clients, and retain them while another client is busy. Cancellation, session-generation replacement, disabled Continuous policy, and service shutdown cannot carry an old intent into a later activation.

At the next eligible monitor start, recheck the origin, generation, and cancellation signal, then consume the intents once. Pass a matching setup name to the existing Continuous instance. The engine checks that name after its own settings read and lease acquisition, so an intervening setup change cannot force another binding. This bypasses a repaired persistent failure, not request accounting: existing calls, candidate attempts, leases, consent, and budget limits remain authoritative.

## Native runtime boundaries

Each POSIX instance binds inside an exclusively created 0700 directory; this parent, not a post-bind pathname chmod, is the access boundary. Node/libuv unlinks its original Unix socket pathname even when a regular file or ancestor symlink replaced it. After jobs and release acknowledgements drain, move the instance directory entry into a private retained container before closing Node's listener. Delete only the recognized socket and empty owned directories. Keep unknown files/symlinks for recovery. If the namespace cannot be retired, retain the live closed-to-work owner and require a permissions repair and explicit stop retry.

The model signature hashes the exact existing JSON serialization. Equal hashes preserve the engine's existing candidate keys and Continuous configuration identity; a definition with different serialization is unavailable, not a reason to reset budgets. Static metadata uses an in-memory credential store and no refresh. Only an actual resolver transport creates the public SDK credential runtime. Its final public `transformHeaders` hook revalidates capability and evidence after auth awaits, without returning header values to Pi.

Unattended permission stores a setup/policy digest and an independent model/location binding, not a former Pi context. Normal closed clients remain in the durable protected-session ledger while their PID is alive but do not block zero-client scheduling; ambiguous losses and replacement gaps do. `Execution.liveClients()` supplies file protection and the missing-settings guard, while `Execution.participants()` supplies queue reservations and work eligibility. An unrelated attach or daemon restart does not remove retired protection. Only confirmed PID exit or a matching published replacement releases the corresponding record. A consent publication failure latches automatic work off for that service instance and prevents automatic exit from silently clearing the barrier. Failed revocation or uncertain consent must not restore an older persisted grant through implicit restart; retain the paused owner and evidence, repair persistence, and revoke the retained grant before an explicit restart.

The resolver uses independently available agent-root `auth.json`/`models.json` configuration and the environment captured at service start. Credential commands execute non-interactively from the canonical agent root, not from a former Pi working directory. Handover must disclose this provider/account boundary; changing the service environment requires a restart. Parent runtime accounts, registered providers, and conversations are not copied.

Persistent credential semantics remain those of the supported public SDK, including its path/lock assumptions; stop the service and drain Pi before relocating the agent root or replacing auth storage out of band. Do not claim a stronger credential-store filesystem CAS than the SDK provides.

## Legacy-process handover

An absent operation lock proves only that no observed transfer holds it, not that an idle old Pi process is absent. Before first daemon-owned mutation, require an explicit reviewed handover that instructs the operator to close or upgrade every old Pi process. Hold the existing operation lock while publishing the private root-bound handover record. Never silently fall back to the old engine. Existing operation locks still prevent competing observed transfers; older binaries cannot be made to honor a new marker retroactively.

Rollback requires explicit service stop and verified owner exit, preserved journals/backups, and closing all upgraded clients before running an older engine. Do not restore old settings bytes or downgrade over a pending/newer journal.

## Platforms

Use a private Unix-domain socket on POSIX and a root/user-bound named pipe on Windows. No TCP listener is needed. POSIX ownership, mode, and inode checks are testable on Linux. Native Windows ACL/process behavior and macOS terminal/logout behavior require native maintainer evidence before advertising new guarantees; retain the previous package's limitations explicitly in the migration record.
