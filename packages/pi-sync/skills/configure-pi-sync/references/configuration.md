# Pi Sync settings reference

This is the authoritative public settings reference for Pi Sync.
The configuration skill explains settings and investigates Pi Sync errors. It does not edit settings. Use **/sync → Settings** for changes.

- **Configure a setup:** [Required fields](#settings-ownership-and-required-fields), [Manager](#editing-in-the-manager), [Version 10 example](#complete-version-10-example), [Backends](#required-backend-shapes)
- **Choose what syncs:** [Agent-directory scope](#agent-directory-scope), [Included content](#included-content), [Excluded paths](#excluded-paths), [Transfer size limits](#transfer-size-limits), [Machine-local settings fields](#settings-field-merge-and-machine-local-fields)
- **Manage automatic work:** [Startup and shutdown actions](#startup-and-shutdown-actions), [Legacy setups and upgrades](#legacy-setups-and-upgrades), [Waiting, skipped transfers and recovery](#waiting-skipped-transfers-and-recovery), [Autonomous sync](#autonomous-sync), [Daemon retirement](#daemon-lifetime-and-unattended-permission), [Continuous sync](#continuous-sync)
- **Handle problems:** [Status](#status-display), [Debug mode](#debug-mode), [Secret scanning](#secret-scanning), [Diagnostics](#diagnostics), [Local troubleshooting](#local-troubleshooting), [Merge and partial progress](#content-merge-and-partial-progress), [Old settings and recovery](#unsupported-old-settings-and-recovery)

## ⚙️ Settings

The canonical private user file is:

```text
~/.pi/agent/pi-sync.json
```

Pi's configured agent directory replaces `~/.pi/agent` when applicable.
Missing settings load as unconfigured without creating an agent directory, file, temporary file, or lock.

Explicit setup creates the file atomically. On POSIX, Pi Sync creates and replaces it with mode `0600`.
Pi Sync processes coordinate settings access through `pi-sync.json.mutation-lock`. Editors that do not use the lock should not save during a Pi Sync settings operation. Within one process, reads wait for earlier writes, even those still waiting for the lock.

Under the lock, Pi Sync validates the existing and proposed documents before saving. Relabeling malformed, invalid, or unsupported settings as a supported version does not bypass validation. Pi Sync flushes a private temporary file and renames it over the canonical file without first moving the active file away.

Credentials stay in the private settings file and never appear in menus, reviews, status, notifications, errors, logs, or completion metadata.

A private `pi-sync.local.json` containing a valid supported document is copied byte-for-byte to `pi-sync.json`.
The old file remains as a recovery copy.
If both paths exist, `pi-sync.json` wins and the legacy file remains untouched.
If an older interrupted replacement left `pi-sync.json` missing and a hidden `.pi-sync.json.*.schema-migration-source` or `.pi-sync.json.*.migration-retired` file remains, settings access stops instead of loading the legacy copy.
Close every Pi process, preserve all recovery files, and review the retained settings before restoring the correct document to `pi-sync.json` with private permissions.
Do not delete recovery evidence or accept defaults to bypass this check.

### Settings ownership and required fields

Storage connections hold reusable server addresses and credentials.
Sync setups hold a connection reference, exact storage coordinates, included paths, and behavior for that setup.
Changing a shared connection affects every setup that references it.
Global settings apply to all setups on this device; they are not remote policy.

| Scope | Fields | Required values and defaults |
| --- | --- | --- |
| Document | `version`, `onSwitch`, `storageConnections`, `syncSetups` | All are required in a manually written document; versions 3 through 10 are supported. |
| Current setup | `activeSyncSetup` | Required when setups exist; absent when the setup catalog is empty. |
| Global preferences | `skipSecretScan`, `showStatus`, `debug` | Optional booleans; defaults are false, true, and false. |
| Setup selection | `sync.scope`, `sync.include` | Directory scope requires version 7 or later and omits `include`; selected-path setups require `include`. |
| Startup and shutdown | `sync.onStartup`, `sync.onShutdown` | Version 10 requires both actions (new setups default to `"off"` for each) or the [legacy fields](#legacy-setups-and-upgrades), never a mixture in one setup. |
| Setup behavior | `sync.mergeSettings`, `sync.mergeContent`, `sync.partialSync` | Optional booleans; all default to false. The retired keys `sync.agentMode` and `sync.continuous` are accepted as booleans but ignored. |
| Transfer size limits | `sync.maxFileSizeMiB`, `sync.maxDirectorySizeMiB` | Independent optional positive whole numbers; absence means Off. Either value requires version 9 or later. |
| Portable policy | `sync.localFields` | Optional array; any explicit array, including `[]`, requires version 4 or later. |
| Content/partial policy | `sync.mergeContent`, `sync.partialSync` | Enabling either requires version 5 or later. |
| Path exclusions | `sync.exclude` | Optional array; an explicit array, including `[]`, requires version 6 or later. |
| Directory exceptions | `sync.reinclude`, `sync.sessions` | Optional with directory scope. `reinclude` wins over `exclude`; sessions require `true`. |

Do not downgrade the settings version when an option is turned off.

<a id="automatic-sync-controls"></a>

### Startup and shutdown actions

Choose **On startup** and **On shutdown** independently in **/sync → Settings** for the current setup. All 12 combinations are valid. Creating a setup or joining an existing remote starts with **Off** for both. Saving does not start a check or transfer.

| Row | Choice | JSON value | Effect |
| --- | --- | --- | --- |
| On startup | Off | `"off"` | Do not schedule a check or transfer. |
| On startup | Check only | `"check"` | Compare local hashes and remote metadata with the last accepted sync (the baseline). Report changes without publishing, applying files, or advancing the baseline. A changed revision or missing baseline does not prove a conflict. Git may fetch objects into its private cache. |
| On startup | Pull only | `"pull"` | At idle, apply eligible remote changes only if there is a baseline and no unsynced local change, even on an unrelated selected path. Never publish or switch to two-way sync. |
| On startup | Sync | `"sync"` | At idle, attempt a two-way transfer. Merge only what the current policy allows. |
| On shutdown | Off | `"off"` | Do not schedule an exit transfer. |
| On shutdown | Push only | `"push"` | When selected local content has changed, try to upload it. Pi Sync can read the remote for safety but does not apply remote files locally or overwrite unmerged remote changes. |
| On shutdown | Sync | `"sync"` | Attempt a two-way transfer only when no other registered Pi uses this agent directory. If Pi Sync cannot verify this, skip the transfer, even for an upload-only plan. |

Only TUI and RPC run these actions. The startup action applies at the next session start, including new, resume, fork, and `/reload`. Explicit shutdown actions run only on quit, not on those session changes. They apply to all selected content. They neither require nor select `sessions`. **On setup switch** is a separate preference.

**Off** does not disable process registration, protection of active sessions, or required local transaction recovery. Startup can restore interrupted changes before starting new work. Print and JSON modes can register for protection but do not run automatic checks, transfers, or recovery.

Explicit automatic transfers require a baseline and matching selection and machine-local field policies. Establish the baseline with a reviewed transfer first. Pi Sync rechecks the setup, local and remote versions, file protection, transfer limits, and secret-scan policy. Automatic publication requires a lease or verified conditional writes. Transfers can replace or delete selected files. Automatic work never forces a direction, prompts for approval, sends conflicts to a model, or reloads resources. Use `/sync` for changes that need review. Invoking this skill grants no transfer permission.

### Legacy setups and upgrades

Versions 3–9 use **Automatic sync** (`sync.automatic`, a required boolean) and **Startup transfer** (`sync.automaticTransfer`, an optional boolean that defaults to `false`). Version 10 can keep these fields for setups that you have not converted. Neither new field is valid before version 10. Each setup uses either the two explicit actions or the legacy format.

| `automatic` | `automaticTransfer` | On startup | Legacy shutdown |
| --- | --- | --- | --- |
| false | false | Off | Off |
| true | false | Check only | Push only if sessions are selected |
| false | true | Sync | Off |
| true | true | Sync | Push only if sessions are selected |

The legacy push covers **all selected content**, not just sessions. It can run on new, resume, fork, or quit, but not on `/reload`. Excluding sessions can therefore stop a legacy push. It does not stop an explicit **Push only** action.

Starting Pi, opening Settings, changing unrelated preferences, or converting another setup does not convert a legacy setup. Before adding or converting a setup, close or upgrade older clients sharing this agent directory. The first save that requires version 10 upgrades the **entire private settings file**. Older clients cannot read even an unconverted setup in that file. Remote snapshots do not change.

For a legacy setup, the picker shows the other action and warns if saving will upgrade the file. Selecting either action, even its current value, immediately converts this setup and saves both actions. Press Escape in the picker to keep the old behavior. If startup choices include **+ Push only on quit**, selecting one also authorizes uploads on quit even if you later deselect sessions. If you do not want any automatic uploads, set **On shutdown** to **Off** first and choose **Off**, **Check only**, or **Pull only** for startup.

For example, the [WebDAV setup below](#complete-version-10-example) uses the legacy conditional push. Selecting **On shutdown → Push only** keeps **Check only** at startup and replaces the legacy fields. Its `sync` object then looks like this:

```json
{
  "include": ["settings.json", "sessions"],
  "onStartup": "check",
  "onShutdown": "push"
}
```

To stop new automatic work after upgrading, use a compatible client to set both rows to **Off** for each affected setup. This does not undo transfers or downgrade the file. Keep settings, journals, and backups. Resolve [pending recovery](#waiting-skipped-transfers-and-recovery) before considering a rollback. Never lower the version number, delete a journal, or force replay. Restore a private pre-upgrade settings copy only after all Pi processes have exited, recovery is complete, and you have verified that the copy still matches the setup and storage. If in doubt, keep the compatible client.

### Editing in the manager

Open `/sync` → **Settings** to go directly to **Pi Sync Settings**.
The screen uses a searchable flat list without category navigation. Compare content rules separately from file contents.
**Storage location** edits the current setup's coordinates, while **Manage sync setups** and **Manage storage connections** retain the catalog and affected-setup reviews.
Returning from catalog management refreshes the rows; switching or removing the owning setup closes its old Settings screen.

Descriptions identify the owner: this setup, all setups on this device, or shared connections.
Simple choices report saving, then a setting-specific confirmation or an error in Pi's notifications. They preserve the selected row and search during refresh and restore the previous value if saving fails.
Escape closes the screen without undoing successful saves.
Complex values retain their input/review flows.
Selecting an **On startup** or **On shutdown** action saves immediately without a separate review. For [legacy setups](#legacy-setups-and-upgrades), selecting either action saves both.

The main menu shows cached status separately from transfer, inspection, and management actions. **View differences** (`/sync diff`) reads current file differences only when selected. In TUI, select an entry to inspect one text diff; RPC shows the file summary. It works with Debug mode off and is not a comparison against the last sync.
**Last applied snapshot** shows an ID, not an application time. The menu shortens long IDs; **History** shows the full IDs.
See the [TUI behavior contract](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/tui-contract.md) for scopes and transfer branches.

RPC reports the settings path and offers setup and connection catalog dialogs, not the TUI preference or masked-credential editors. Print and JSON do not support `/sync`. Use a TUI session for routine settings changes.

If an offline manual change is necessary, close all Pi processes that use the agent directory and [verify exit of any old daemon owner](#daemon-lifetime-and-unattended-permission) first. Keep a private copy of the valid original, preserve unrelated fields and private permissions, and verify the change on the next session start. Do not edit an unsupported document to bypass recovery. A manual change does not replace a required preference, privacy, policy, or transfer review.

Use `/sync help` to list supported commands.

<a id="complete-version-3-example"></a>

### Complete version 10 example

The active R2 setup shows the defaults. The Git setup can pull on startup and sync on quit. The WebDAV setup illustrates a [legacy policy](#legacy-setups-and-upgrades) in the same file. Review session privacy and automatic transfers before making either backup setup current.

```json
{
  "version": 10,
  "activeSyncSetup": "home",
  "onSwitch": "ask-before-pull",
  "skipSecretScan": false,
  "showStatus": true,
  "storageConnections": {
    "r2": {
      "type": "s3",
      "endpoint": "https://example.r2.cloudflarestorage.com",
      "region": "auto",
      "credentials": {
        "accessKeyId": "<access-key-id>",
        "secretAccessKey": "<secret-access-key>"
      }
    },
    "github": {
      "type": "git",
      "remote": "git@github.com:owner/private-pi-sync.git"
    },
    "nextcloud": {
      "type": "webdav",
      "url": "https://cloud.example.com/remote.php/dav/files/user",
      "credentials": {
        "username": "user",
        "password": "<app-password>"
      }
    }
  },
  "syncSetups": {
    "home": {
      "storage": {
        "connection": "r2",
        "bucket": "personal-pi",
        "path": "pi-sync/home"
      },
      "sync": {
        "include": ["settings.json", "AGENTS.md", "skills", "prompts", "themes"],
        "onStartup": "off",
        "onShutdown": "off"
      }
    },
    "git-backup": {
      "storage": {
        "connection": "github",
        "branch": "pi-sync/home",
        "path": "pi-sync/home"
      },
      "sync": {
        "include": ["settings.json", "AGENTS.md"],
        "onStartup": "pull",
        "onShutdown": "sync"
      }
    },
    "webdav-backup": {
      "storage": {
        "connection": "nextcloud",
        "path": "pi-sync/home"
      },
      "sync": {
        "include": ["settings.json", "sessions"],
        "automatic": true
      }
    }
  }
}
```

Cloudflare R2 is persisted as `"type": "s3"`; R2 is a setup preset, not another schema type.
Temporary S3 credentials may additionally include `credentials.sessionToken`.

### Required backend shapes

- **S3/R2 connection:** `type`, `endpoint`, `region`, and `credentials.accessKeyId` / `credentials.secretAccessKey`.
- **S3/R2 setup storage:** `connection`, `bucket`, and complete relative `path`; `branch` is rejected.
- **Git connection:** `type` and a credential-free SSH or HTTPS `remote`.
- **Git setup storage:** `connection`, `branch`, and complete repository `path`; `bucket` is rejected.
- **WebDAV connection:** `type`, HTTPS `url`, and `credentials.username` / `credentials.password`.
- **WebDAV setup storage:** `connection` and complete relative `path`; `bucket` and `branch` are rejected.

Every backend accepts `.` or `./` for its root; both resolve to `./` and share the same local state and backend identity.
New setups default to `./`, independently of the setup name; Git also suggests branch `main`.
For WebDAV, root means directly under the configured collection URL, not the server root.
For R2/S3, it means the selected bucket root, with no literal `./` object-key prefix.
WebDAV and R2/S3 write `latest.json`, `history.json`, and `snapshots/` there; use separate relative folders or prefixes for independent setups sharing storage.
Existing settings, paths, and local state identities remain unchanged.
Editing a setup defaults to its current path.
Manually written documents still require an explicit non-empty `storage.path`; use `./` rather than an empty string for root.
Git branches are exclusively managed by pi-sync; an existing branch containing unrelated files is rejected rather than overwritten.
Git filenames can contain U+2028 (line separator) or U+2029 (paragraph separator). If an older client reported a malformed tree after Push, check the existing head with an updated client. These characters do not require a new publication.
When adding a setup, locally configured destinations are checked before content selection and review, including equivalent connection aliases.
An occupied destination requires an explicit different path; Git requires a different branch because directories do not isolate publications on one branch.
This check does not contact the server or discover setups configured only on other machines.

Set `sync.scope` for directory scope, or set `sync.include` for selected paths. **Join an existing remote** starts with sessions and both [automatic actions](#startup-and-shutdown-actions) off, then reviews the remote policy without transferring files.

New TUI setups recommend **Selected paths**: Recommended includes the nine non-session Pi roots below, and Minimal includes only `settings.json` and `AGENTS.md`. Agent-directory scope is an explicit alternative.
The setup review shows the scope and exact backend destination.
R2/S3 requires an explicitly entered existing bucket and never creates one.
Saving setup or connection settings does not transfer files.

Invalid fields retry without discarding earlier answers.
Retryable local I/O failures retain the exact draft for another Save.
Stale reviews and invalid settings files require reopening or repairing current settings rather than overwriting them.
A separately saved connection remains if the surrounding Add setup flow is cancelled.

**Edit storage location…** changes only bucket, branch, or path.
Use **Settings** for the current setup's content and automatic actions; editing another setup's coordinates does not make it current.
`activeSyncSetup` must reference an own-property setup when any setups exist and must be absent when the setup catalog is empty.
A referenced connection cannot be removed.
The current setup must be switched before removal when other setups exist.
Removing the last setup is allowed; local removal never deletes remote history.
Two setups cannot resolve to the same normalized backend location.

The global **On setup switch** setting persists as `onSwitch` and applies whenever any setup is made current.
It accepts:

- `ask-before-pull` — switch, then ask in TUI whether to start a reviewed pull;
- `pull-after-switch` — require observable UI and start the normal reviewed pull;
- `switch-only` — switch without reading or applying remote content.

### Status display

The global `showStatus` setting accepts a boolean and defaults to `true`.
Set it through **/sync → Settings → Show sync status**; changes are saved and applied immediately for every setup.
When `false`, pi-sync clears and suppresses status text for background checks, manual and automatic transfers, and review attention.
TUI review widgets and TUI/RPC notifications remain available, and lifecycle cleanup still clears any stale status owned by pi-sync.

Pi Sync also publishes optional semantic metadata through the [extension-neutral status protocol](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-statusline/docs/extension-status-protocol.md).
Pi Statusline uses that metadata to show short static markers for active work.
The existing configured icon identifies Sync without an extra duplicate label.
Native Pi footers, RPC observers, and older or absent metadata consumers still receive the original readable status value.
This is not permission to sync, change retry policy, or erase recovery evidence.

Use the manager and [local troubleshooting](#local-troubleshooting) to inspect recovery requirements rather than treating a short marker as a complete diagnosis.

<a id="debug-startup-timings"></a>

### Debug mode

The top-level user setting `debug` is an optional boolean and defaults to `false` for every setup. Use **/sync → Settings → Debug mode**. UI changes save immediately through the ordered, atomic settings writer. There is no project or environment override.

Pi uses the saved value from session start, including `/reload`, new, resume, and fork, for logging, timing display, and `pi_sync_debug` availability in TUI and RPC. Turning on Debug mode does not start a check or transfer or grant permission for work after Pi exits.

#### Ask Pi to explain a check

`pi_sync_debug` is available only in TUI and RPC sessions started or reloaded with Debug mode on, subject to Pi's tool allowlist. `latest` reads the most recent matching summary within the last 64 KiB of the private log. `recheck` reads the current setup's remote storage and returns a sanitized summary without prompting. The tool does not publish, apply, test writes, or repair History.

A summary can include times, where the check came from, whether a previous sync was recorded, which side changed, whether file selections agree, file counts, and fixed failure categories. Stale, unavailable, and not-run results are not evidence of equality. Results omit secrets, setup names and fingerprints, addresses, paths, device names, snapshot IDs, content, and raw errors or log lines.

<a id="shared-log"></a>

#### Private log

Pi Sync appends JSON records to `<getAgentDir()>/pi-sync.log` (normally `~/.pi/agent/pi-sync.log`). Print and JSON modes do not write this log. Records with `source: "pi-sync-daemon"` are from legacy releases and are not evidence of a currently running daemon. The old operational `pi-sync-lifecycle.log` is also historical; neither log is a recovery journal.

Records use fixed events and outcomes rather than error text. They can include timestamps, process IDs, durations, counts, and an opaque operation ID when available, but not credentials, local paths, remote addresses, synced content, subprocess output, or model data. Neither timestamps nor file order prove which action caused another. The file is private (`0600` on POSIX when created). Logging is best effort: an unsafe file or write failure can leave records missing without causing a sync failure.

`pi-sync.log` at the agent root stays local regardless of the selection policy. Include and re-include rules cannot override this protection. If an older setup or remote snapshot included this name, preserve the local and remote data and review the reported settings or snapshot error. Do not force a pull or use the error as a reason to rewrite remote history. Protection does not erase previously retained snapshots.

Turn **Debug mode** off and start a new session or use `/reload` to stop new logging in that Pi process. Existing bytes remain; the log is not rotated or deleted automatically. Close all Pi processes that use the agent directory and verify that no legacy daemon owner is running before archiving or removing it. Store archives outside the agent directory, especially before downgrading to a version that may not protect this path. Review the file before sharing it.

#### Startup timing display

With `debug: true` at Pi session start, reports show local initialization after recovery and settings resolution, then background work when it ends.
The report shows one line per stage, followed by a total.
TUI reports are stored as custom session entries, so they remain in the transcript after `/reload` and later notifications without entering model context.
RPC reports remain notifications.
Stages include transaction recovery, settings reads, inspection import, backend initialization, local snapshot, sync state read, remote head, operations import, and automatic transfer when those stages run.
Automatic-transfer details separate authorization, journal recovery, state and local reads, remote-head reads, snapshot downloads, merge planning, backup, publication, local apply, baseline writes, and cleanup.
Repeated stages aggregate elapsed time and show a call count.
Stage output stays bounded during retries.
Inspection-and-guards, automatic transfer, journal recovery, and unchanged verification include their nested stages; durations overlap and must not be summed.
An eligible no-change transfer reports `transfer result: unchanged (fast path)`.
Totals use a monotonic clock and include waits within each flow, not Pi's complete startup, the initial extension import/factory, or time queued for idle startup transfer.
Recovery failures before valid settings can be read cannot enable a timing report.

Interrupted stages are marked `interrupted`; cancelled or failed background work is marked `stopped`.
Session replacement and shutdown suppress late reports from the old session.
Labels and durations contain no credentials, paths, file contents, remote addresses, or error text.
TUI reports remain in session history even after debugging is disabled, without adding model messages. Print/JSON produce no timing reports. Manual and shutdown work do not produce these startup reports.

### Secret scanning

The global `skipSecretScan` setting accepts a boolean and defaults to `false`.
Set it through **/sync → Settings → Skip secret scan**; changes are saved immediately and apply to subsequent pushes for every sync setup, including automatic pushes.
When `true`, pushes skip the local secret scan; other safety checks and confirmations remain unchanged.
Enable it only after reviewing the destination and selected content because files containing secrets can be uploaded.

### Diagnostics

Use **/sync → Settings** to review sync setups and storage connections. Use **View differences** to compare files without transferring them, or ask Pi to use the [Debug tool](#ask-pi-to-explain-a-check) for a baseline-relative check. Neither read proves that storage accepts writes. Push keeps its existing safety checks, including temporary conditional-write probes on WebDAV and S3/R2.

If a WebDAV publication activated a snapshot but left its entry missing, open **/sync → History** and select **Repair active snapshot history** when offered. The confirmation names the setup, destination, and snapshot. After approval, Pi Sync runs an isolated conditional-write probe and cleans it up, then adds the missing entry if it is still needed and safe. The active snapshot and local files stay unchanged. This action is separate from diagnostics and is never automatic.

### Local troubleshooting

Use the first concrete error, not a generic recovery hint appended to it. Start with checks that do not contact storage.

| Error or symptom | Local check and next action |
| --- | --- |
| **Autonomous sync requires a separate policy review** | This message comes from an older build. Close old Pi processes and [verify the old daemon has exited](#daemon-lifetime-and-unattended-permission) before upgrading. Use reviewed **Sync now** or choose [startup and shutdown actions](#startup-and-shutdown-actions). |
| **Agent directory changed or has an unsafe filesystem layout** | The local scan could not establish a stable filesystem view. Use file metadata to check the agent root, Pi's `settings.json`, the effective session directory (including any `--session-dir` override), and in-scope paths. Symlinks in the session directory path and hard-linked candidate files can trigger this error; ordinary symlinks encountered in the directory scan are skipped. Check whether another Pi process or editor is changing files during the scan. Do not change synchronization settings unless the evidence identifies a relevant setting; this error alone does not identify a path or field. |
| **Another Pi process uses this agent directory** | Leave one Pi open for the transfer and close the other Pi processes that use the same agent directory. Review `/sync diff` before retrying. Pull checks for a peer before saving its backup and again at the write boundary. If Pi reports an unverified apply, preserve any journal and backups. For multi-window use, consider **On startup → Check only** and **On shutdown → Off**. See [waiting and recovery](#waiting-skipped-transfers-and-recovery). |
| **Transfer blocked by size limits** | Check the reported paths and byte counts. Use `/sync diff`, then narrow the selection or review a different source. See [transfer size limits](#transfer-size-limits). |
| **Malformed or unsupported settings** | Check the canonical path and documented version and field constraints. Preserve the original private bytes and follow [settings recovery](#unsupported-old-settings-and-recovery); do not replace the document with defaults. |
| **Backend access or publication failure** | Use the reported error class to distinguish credentials, a missing location, transport, and publication safety. A 404 alone does not identify which remote resource is missing. If local checks are insufficient, explain the [read and recovery options](#diagnostics). Do not treat a successful read as proof of write access. |

A local check does not verify remote connectivity or permissions. A fresh comparison can also stop at a local scan error before contacting storage.

### Retired ignore-file policy

Pi Sync no longer supports `.syncignore` or custom ignore files. A settings document with any `sync.pathPolicy: "ignore-file"` or `sync.ignoreFile` entry is blocked, even if that setup is inactive. Remote snapshots in versions 6 and 7, pending ignore-file recovery, and accepted local state tied to the retired policy are also blocked. The settings version itself does not need to change. Do not use `--force`, strip the policy fields, or delete recovery files to make the operation proceed.

#### Start at a fresh storage location

If only the remote snapshot or last accepted sync is blocked, keep your current setup and give it a new, empty destination. This requires valid local settings and no pending recovery. If you need files that exist only at the old destination, recover them with the compatible release and the original setup and rules first.

1. Set the setup's [startup and shutdown actions](#startup-and-shutdown-actions) to **Off**. Open **/sync → Settings → Storage location**.
2. For R2/S3 or WebDAV, enter an unused path, such as `pi-sync/selected-v2`, in **Storage path** or **WebDAV storage path**, respectively. For Git, use a new branch; changing only the path on the same branch is not enough. Review and save the destination. Saving does not transfer files, move history, or delete anything at the old location.
3. Confirm which local files should sync, then review the first **Push to remote** from the device with the files you want to keep. Point the other devices at the new destination before turning automation back on.

#### Recover local settings or pending operations

Changing the storage location cannot fix invalid local settings or clear a pending recovery. Use the steps below if local settings still use the retired policy or an ignore-file operation needs recovery. For other settings errors, see [settings recovery](#unsupported-old-settings-and-recovery).

1. Stop automatic work and close the other Pi clients on the same agent directory. Back up the settings, rule files, and pending journals privately. If needed, use the last compatible Pi Sync release (`@narumitw/pi-sync@0.67.3`, with its bundled daemon `0.13.3`). For a standalone daemon, use matching release `@narumitw/pi-sync-daemon@0.13.3`. [Drain and verify the old owner's exit](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/daemon-retirement.md#stop-and-verify-the-old-owner-before-upgrading) before changing builds. Do not overwrite a running installation or reuse an older settings backup over newer bytes.
2. In the compatible version, finish pending recovery using the original setup. If the remote has files you want that are not available locally, review a Pull before changing setups. A snapshot with only a policy fingerprint requires the matching local rules. Preserve the old remote and its history.
3. Switch to an existing compatible **Selected paths** setup or use **Sync setups… → Add sync setup → Recommended Pi settings** at a separate empty storage location. For Git, use a separate branch. Select **Switch only** and keep session and automatic transfers off while reviewing scope. The old include list may be gone; choose paths explicitly, and do not treat a retired rule file as sync content. Once no setup uses it, archive it outside the agent directory or exclude it before using directory scope.
4. After pending recovery is clear, use **Remove sync setup…** to remove the old local setup in the compatible version. This does not delete remote data. If the replacement setup's accepted state came from a settings file that still had retired setups, use a reviewed transfer with the compatible build after removing them, or give the replacement setup a [fresh storage location](#start-at-a-fresh-storage-location). Then [stop and verify exit of the legacy owner](#daemon-lifetime-and-unattended-permission) before upgrading, and review the first transfer in the new release. Confirm all devices use the intended destination before turning automation back on.

Use `/skill:configure-pi-sync` for help selecting the right branch of this workflow. The skill does not downgrade packages, edit retired settings, clear recovery evidence, or execute a transfer.

### Agent-directory scope

A legacy directory setup in a version 7 or later settings document can use:

```json
{
  "scope": "agent-directory",
  "exclude": ["sessions", "bin", "npm", "skills/private"],
  "reinclude": ["skills/private/shared.md"],
  "automatic": false
}
```

The agent directory is Pi's active agent root, normally `~/.pi/agent/`. Every eligible file is selected unless excluded. A re-inclusion restores an excluded path and only the descendants its rule matches. Literal directories match their subtrees. Rules are relative to the agent root; `sessions/` and `sessions` are equivalent in this scope. The `*`, `?`, and `**` syntax below applies to both lists. List order does not affect matching. If both lists are omitted, all eligible files are selected; the setup wizard saves its starter exclusions explicitly instead of adding them on every read.

Pi's `auth.json`, `trust.json`, their locks, and Pi Sync's settings and private state cannot be re-included. Pi's settings lock, dynamic model catalog cache and its lock, `crashes.json`, `pi-debug.log`, and [Pi Sync's `pi-sync.log`](#shared-log) also stay local. Session paths remain local until explicitly enabled with `sync.sessions: true` (and not still excluded by a rule). The interactive flow requires a privacy acknowledgement. Symlinks are not followed. Agent-directory transfers do not move Pi's session storage root. Before moving a custom session store yourself, remove its old copy from the agent directory or exclude its old path explicitly. Pi Sync protects the current and default session locations, not unidentified old copies. Review what will transfer; the secret scan cannot identify every sensitive file.

The agent-directory scan and projected transfer result are limited to 64 MiB of file content, 16,384 files, and 65,536 visited entries. The projected result counts retained protected sessions and entries such as empty directories that are not stored in a snapshot. Directional apply and merged apply rescan before planned deletions and again before writes. The projection uses current sizes for retained files, but it does not lock out unrelated writers. `settings.json` has a separate 1 MiB limit for session routing. If local files change after review, reopen the transfer preview. A directory replacement is refused if it would remove an unreviewed or excluded descendant.

For new directory-scope transactions, the recovery journal records which image was being removed, which staging files it owns, and when the destination can remain empty. Recovery can resume if the remaining files match that evidence. If a staging attempt stops before ownership is saved, recovery can use a fresh staging path without adopting or deleting the unrecorded files. These files remain local and are excluded from sync. If Node cannot verify a stable filesystem creation time, an operation that needs a durable identity, such as resumed staging or removing a nonempty directory, stops and preserves the evidence. Recovery also stops for unrecognized data at a recorded path. Preserve the journal, backups, and remaining files for manual review. Older journals do not gain ownership evidence when you upgrade; do not downgrade with a pending journal.

Enabling sessions in the unedited recommended setup removes its starter `sessions` exclusion. If you choose to edit the starter rules or change session opt-in later in **Settings → Agent directory scope**, the toggle leaves both rule lists unchanged. For example, keep `exclude: ["sessions"]` and set `reinclude: ["sessions/work.jsonl"]` with `sessions: true` to select only that session.

**Compare sync policies** reviews the remote scope and rules without comparing file contents.

Settings version 7 and snapshot version 5 carry the new policy; older clients must refuse it. A local and remote scope mismatch stops transfer, even when forcing it. Use a matching setup or choose a new location. Adopting same-scope rules does not enable sessions on a device that has not opted in. Existing selected-path setups keep their behavior and stored settings. Changing rules does not transfer data, and excluding a path does not erase its old snapshots.

### Included content

Selected-path setups use ordered, duplicate-free `sync.include`.
Supported Pi roots are:

```text
settings.json, keybindings.json, models.json, AGENTS.md, APPEND_SYSTEM.md,
skills, prompts, themes, extensions, sessions
```

Safe agent-relative custom files or directories may also be included.
Absolute paths, `..`, backslashes, controls, denied secret/settings paths, duplicate case variants, and ambiguous nested paths under reserved roots are rejected.

Built-in directories match whole path components: `skills` includes `skills/a`, not `skills2`.
A trailing slash on a custom path makes it directory-only. For example, `notes/` can receive `notes/a` even if the directory is missing locally. A regular file named `notes` blocks the transfer.
Do not combine a directory with a child such as `["notes/", "notes/a"]`. If an existing setup reports overlapping paths, select just `notes/` for the entire directory or just `notes/a` for that file. If the remote snapshot itself lists overlapping paths, Pi Sync can read the stored selection but will not apply it. Preserve that history and use a separate empty destination for a corrected setup.

When Pull or rollback removes a selected top-level file, the preview uses its spelling on disk. The backup uses the selected name. For example, `agents.md` can be backed up as `AGENTS.md`. If more than one entry matches, preserve the copies and resolve the conflict before retrying. If a selected file changes while Pi Sync saves the backup for this deletion, review the new contents and retry. Skipping confirmation does not bypass these checks.

An empty array is valid.
It means no useful transfer is selected: **Sync now** reports the condition and does not claim that the setup is up to date.
Unselected content remains unmanaged locally and is preserved when republishing existing remote snapshots.

The Included Content editor is a standard bounded multi-select backed by one in-memory draft.
Toggles never write settings.
**Add custom path…** accepts a safe agent-relative file or directory even when it does not exist locally yet, allowing a new environment to select content that exists only in the remote snapshot.
Leaving the editor opens an exact Include/Exclude review with **Save changes**, **Discard changes**, and **Continue editing**; only reviewed Save publishes, while Continue preserves the draft and Discard/cancellation preserves the settings bytes.
RPC remains a read-only summary with the manual `sync.include` path.

Every new snapshot stores the normalized included-content selection separately from the files that happened to exist.
This preserves selected-but-missing paths without syncing `pi-sync.json`, storage credentials, automatic-sync preferences, or setup names.
**Settings → Compare included paths** opens the same review-first flow as a manager operation when local and remote lists differ.
Adoption revalidates the remote head, immutable snapshot, and complete reviewed setup configuration, including the shared connection and credentials, before one atomic settings update.
Cancelling the network check leaves the content list unchanged.
A settings save that has started its atomic replacement can still finish; later cancellation does not undo it.
The saved state changes `sync.include` and exclusion rules together, preserves unknown settings fields, and never pulls files or writes sync state.
Adopting an explicit remote exclude policy also reviews the version-6 upgrade; adopting a legacy no-exclude list clears existing rules to `[]` without downgrading.
Its explicit Continue action starts a fresh **Sync now** route, while **Done** leaves the reviewed settings change saved without implying a file operation.
Keeping this device's list opens the reviewed force-push path and explicitly replaces the remote policy while preserving eligible unmanaged remote files.

Startup checks report an explicit remote-policy difference without applying it.
Pull, including forced pull, pauses on that difference rather than silently expanding local scope.
Status reports matches and exact local-only/remote-only paths.
Old snapshots remain readable.
Because they have no authoritative selection, pi-sync offers only a clearly labeled read-only partial discovery from safe remote file roots; selected-but-missing and preserved-unmanaged intent cannot be reconstructed.
Use **Add custom path…** for any needed path.

Adding `sessions` requires a privacy acknowledgement in interactive flows.
Session JSONL can contain prompts, tool output, file paths, images, and secrets.
Pull protects known active session files. Restart Pi or resume a pulled session to use newly synchronized conversations.

### Excluded paths

`sync.exclude` is an optional per-setup array of relative paths or basic glob patterns; absence means no rules.
For selected-path setups, an explicit array requires settings version 6 or later and publishes snapshot version 4 with selection policy version 2. Selected-path setups without an explicit array keep their existing snapshot format. Directory scope uses snapshot version 5.
New clients still read old settings and snapshots; older clients must refuse the opted-in formats.

For an existing setup in a version-6 document, the `sync` object can contain:

```json
{
  "include": ["settings.json", "skills", "extensions"],
  "exclude": ["skills/private", "extensions/**/*.test.ts"],
  "automatic": false
}
```

Rules win over `include` in selected-path setups and are anchored to the logical snapshot root, with `/` separators on every platform. In directory scope, a matching `reinclude` rule can restore an excluded path.
Literal paths match themselves and their descendants; `skills/private` does not match `skills/private-copy`.
`*` and `?` match within one segment; whole-segment `**` matches zero or more segments.
A matching directory excludes its whole subtree, including hidden files.
Matching is case-insensitive, includes dotfiles, and combines rules with OR, independent of rule order.
Use `**/*.log` for a filename pattern at any depth; `*.log` matches only at the root.
Sessions use virtual `sessions/...` paths even when stored in a custom physical directory.
A trailing `/**` also excludes its root. In selected-path setups, excluding `sessions` or `sessions/**` disables the [legacy conditional push](#legacy-setups-and-upgrades), not an explicit shutdown action.

Inline `!` negation, comments, braces, character classes, extglobs, absolute/drive/UNC paths, traversal, backslashes, controls, empty rules, and case-equivalent duplicates are rejected.
The limits are 1,024 rules, 4,096 UTF-8 bytes per rule, and 256 KiB total.
Overlapping rules and rules for currently absent or unselected paths are allowed.
This syntax is not Git ignore compatibility and does not load an ignore file.

**Settings → Excluded paths** uses a JSON-array draft and an exact **Save changes**, **Discard changes**, or **Continue editing** review.
Empty input keeps the current draft; `[]` clears rules.
Only Save writes settings; it upgrades a selected-path setup's settings to at least version 6. Cancelling or a stale/failed save leaves the previous valid settings intact.
Changes apply to subsequent operations and do not start a transfer.
The canonical user file is the only scope; no project override or environment-variable mirror is added.
RPC remains read-only and shows the manual settings path.

Collection skips excluded content before reading its bytes and prunes excluded directories.
Pi's own session-directory configuration may still need to be read to resolve a session root; exclusions do not replace Pi configuration resolution.
Push, pull, merged and automatic sync, previews, rollback, accepted hashes, and conflict evidence honor the same rules.
Excluded local files are not overwritten or deleted; ancestor replacements that would remove excluded descendants are refused.
New publications omit matching remote files even if those files were previously preserved, while other unselected remote content retains its preservation behavior.
Old history and backups are **not erased**.

Comparison and adoption include both lists, even when no matching file exists.
Ordinary and automatic transfers, including forced pull, pause on a remote-policy difference.
Review the rules and use the existing confirmed force push to publish this device's authoritative policy.
Removing a rule can expose local content or permit remote replacement.
Clearing rules retains `[]` and the newer versions; never downgrade in place.
A pending transaction or merge journal under different rules remains available for reviewed recovery rather than replaying old writes.
To return to an older client, stop automatic work, resolve pending recovery with a compatible client, preserve backups, and create a separate reviewed legacy-compatible setup/location.

### Transfer size limits

Use **/sync → Settings → Max file size** or **Max directory size** for the current setup. The file limit applies to each included file. The directory limit applies to the sum of included files in each directory below the logical sync root, including the logical `sessions/` tree. A nested file contributes once to each of its parent directories below that root. The root itself has no size limit from this setting. A size equal to the limit passes.

Both settings default to **Off** and can be set independently. Enter `Off` or a positive whole number of MiB (`1 MiB = 1,048,576 bytes`) whose byte count is a safe integer. The settings file takes JSON numbers, not strings, booleans, zero, fractions, or `null`. For non-TUI use, follow the [offline editing precautions](#editing-in-the-manager). For example, in a version-9 document, add the following fields to the existing `syncSetups.<name>.sync` object:

```json
{
  "maxFileSizeMiB": 4,
  "maxDirectorySizeMiB": 8
}
```

Omit a key to turn that limit Off. There is no project or environment override. Older documents are not changed merely because both limits are Off. Limits require version 9 or later. Preserve version 10 if the document already uses it. In the TUI, review the compatibility warning before the first save that upgrades the file. **Close or upgrade older Pi processes that share this agent directory before enabling a limit.** Older releases without version 9 support cannot use any setup in the version-9 document, even after both limits are cleared. Each device enforces its own limits, with no snapshot format change or remote settings migration.

A saved change applies to subsequent transfer attempts. It starts no transfer and grants no new automatic permission. If the change invalidates existing permission, review automatic transfers again through the existing controls. Pi Sync measures the actual uncompressed bytes after content selection, portable field projection, and any applicable merge or conflict resolution. It checks each side's proposed image separately, so the same path on both sides does not count twice. With partial sync or live-session protection, count only what belongs to that side's selected result. Ignored paths, preserved out-of-scope content, and old destination bytes outside that result do not count. Neither do transport encoding, backups, or History.

A violation blocks new publication or local apply without skipping the offending files or advancing the accepted baseline. This applies to automatic work and reviewed rollback. Neither `--force` nor `--yes` bypasses it. The error lists a bounded set of relative paths, measured sizes, and limits, plus the omitted count if there are more findings. An unchanged automatic size violation is a safety block, not a transient retry. The existing scan, decode, merge, and backend bounds still apply and can stop work earlier.

Use `/sync diff` to inspect the difference or policy mismatch. For example, if `skills/local-cache/` makes `skills/` exceed an 8 MiB directory cap, exclude `skills/local-cache` in Settings. Check the new selection, then use `/sync push` and confirm the reviewed direction if this device is authoritative. Review any policy replacement separately; a legacy policy mismatch can require a reviewed `/sync push --force` without `--yes`. If the remote is authoritative, use a reviewed `/sync pull` with an applicable selection. Previous remote versions remain in History; Pull keeps its local backup, so a compliant source can replace larger managed destination bytes without losing the restore point.

Read-only reviews remain available. A new limit does not prevent verified reconciliation of an already committed transfer. A pending local-only merge can still be blocked: matching local files do not prove that the interrupted transfer wrote them. When a limit is on, local-only merge recovery also stops if it finds new or changed included files outside the journal's recorded images. Keep the settings, backups, and journals. Review the limits and verify the local and remote snapshots with a compatible Pi Sync release before retrying. Turning both limits Off restores the previous size policy for future transfers without lowering the settings version or rewriting history.

<a id="automatic-startup-transfer"></a>

### Waiting, skipped transfers and recovery

For example, consider the [Git setup](#complete-version-10-example) with **Pull only** on startup and **Sync** on shutdown.

1. **Waiting at startup** (TUI: `Sync deferred`; RPC: `sync waiting` and one informational notice). If another registered Pi uses this agent directory and the plan needs local writes, Pi Sync defers the entire **Pull only** or **Sync** transfer. It does not publish, save conflict progress, create a backup or journal, or advance the baseline. This also applies to legacy **Startup transfer**. An upload alone does not need this delay.
2. **One possible retry.** The wait lasts 30 seconds from the first deferral. Only an idle event (`agent_settled`) in the same session can start a retry. If another Pi is still present, Pi Sync waits without contacting storage or extending the deadline. There is no polling. Closing a window alone does not trigger a retry. With no eligible event, the hint expires and nothing runs. An eligible retry has its own 30-second limit and checks the current baseline, local files, remote version, and policies again. It cannot queue another attempt. Opening `/sync`, cancellation, a setup or policy change, session replacement, reload, or shutdown ends the wait. Uncertain ownership or pending recovery requires review. A retry never replays a local transaction or merge journal, even for legacy setups.
3. **Skipped on quit.** Shutdown **Sync** does not wait for other windows, retry, or fall back to Push. If two windows quit together, both can skip. Pi Sync sees only registered Pi processes, including those in other projects that share the agent directory. This is not a guarantee that the last window syncs.
4. **Review or recovery.** A manual two-way sync that needs local writes stops before publication if another registered Pi uses the directory. It never queues your confirmation. Leave one Pi open and review `/sync diff` before retrying a refused or skipped transfer. If another process appeared after publication or partway through local writes, the transfer may already have changed data. If you see `sync recovery` or a warning about an interrupted write, keep the journal and backups. Verify the interrupted transfer with a compatible client before retrying. A pending journal is not permission to publish under **Pull only** or to start an exit transfer. See [merge recovery](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/merge-implementation-audit.md).

If Pi Sync cannot verify the process identity in a valid registration, it keeps the session paths protected. You can still switch or fork sessions. Pi Sync blocks managed local writes and does not schedule a retry for an unverified process.

Pi Sync sets a separate 30-second deadline for shutdown work, but Pi can exit sooner. For example, Pi 1.9.0 allows only 5 seconds for shutdown after losing its terminal. If you need to verify a transfer, run it before you quit. Deadlines cancel work; cleanup can take longer.

An automatic transfer never reloads resources. Reload or restart explicitly when ready. For a fresh baseline-relative comparison, ask Pi to recheck in [Debug mode](#debug-mode).

#### Unchanged transfer fast path

For a startup **Sync**, Pi Sync reads a fresh remote head instead of trusting the earlier startup observation.
It can return without downloading the remote snapshot or writing a baseline only when the head ID/revision and ordered selection match a complete clean merged baseline, local portable hashes match that baseline, and the current ancestor cache is valid and complete for the enabled merge policy.
Local files, state, settings, idle authorization, and session ownership are rechecked after ancestor reads.
This path makes no managed-file, remote, baseline, or ancestor-cache changes; it does not re-download and verify an already accepted immutable snapshot or run normal no-transfer retention cleanup.

Manual sync retains the full path.
Directional/legacy baselines, missing revisions or selection metadata, unresolved groups, changed policy or content, and missing/invalid/incomplete ancestors also retain the full path.
Partial-sync setups keep the full path even with no unresolved groups, so snapshot-format upgrades and partial-state maintenance are not skipped.
A baseline established by a directional push/pull may therefore need one full automatic sync before later starts use the fast path.
Across startup inspection and transfer, an eligible unchanged setup makes two fresh head reads, with no snapshot download; a normal full no-transfer merge makes three head reads and one snapshot download in addition to inspection.

<a id="experimental-agent-mode"></a>

### Autonomous sync

**Retired:** `sync.agentMode` has no effect. Use reviewed **Sync now** or [startup and shutdown actions](#startup-and-shutdown-actions). Existing conflict evidence and journals remain available for reviewed recovery. See [daemon lifetime and unattended permission](#daemon-lifetime-and-unattended-permission) for upgrade precautions.

<details>
<summary>Legacy Autonomous sync behavior (not supported by this release)</summary>

Autonomous sync uses the unchanged `sync.agentMode` key, an optional per-setup boolean that defaults to `false`.
Open **Settings → Autonomous sync** and review the setup, destination, content policy, transfer authorization, model disclosure, costs, and autonomous writes before enabling. For directory scope, the review shows session opt-in separately from path rules.
RPC users can authorize Autonomous sync by explicitly setting this field to `true`.

Autonomous sync authorizes one eligible merged sync at the next session startup and the same flow from **Sync now** or `/sync sync`, without another transfer confirmation.
It can publish, replace, or delete selected local and remote content.
The selected Pi model resolves supported text and settings conflicts; eligible conflict content is sent to its provider and may incur costs.
It is independent of `sync.automatic` and `sync.automaticTransfer`; neither existing preference is changed.
Disabling Startup transfer alone does not disable Autonomous sync.
Saving never starts a transfer from Settings.
The atomic write cannot be cancelled after its final cancellation check.
A completed save remains in effect after cancellation or session replacement; reopen Settings to read the saved value.
TUI/RPC are supported; print/JSON and shutdown do not start a resolver.
Autonomous sync alone adds no polling or daemon.
Separately enabled Continuous sync provides recurring work while Pi remains open.

An accepted baseline, matching included-content/local-field policies, and conditional or lease-protected publication remain required.
First-source selection, policy migrations, explicit push/pull, and rollback keep their existing reviewed flows.
`--yes` does not enable Autonomous sync or authorize model disclosure.
Completed transfers never reload resources automatically.

The daemon uses the initiating session's selected model only if both agree on its full definition and authentication source.
If the daemon refuses the model, align the Pi host and the daemon's bundled Pi catalog or verify a model that matches on both sides. Selecting an older ID does not help if its definition still differs.
The daemon does not choose a fallback; ordinary sync without model resolution is unaffected.
The resolver has an independent in-memory SDK conversation, no tools, no parent conversation, and no discovered extensions, skills, project instructions, or MCP servers.
Only conflict units are disclosed.
Settings units contain only the conflicting root fields, with coupled fields kept together; the model selects a complete local or remote unit.
Other fields are assembled by deterministic code.
For text, the model can replace only overlapping edit hunks; code preserves the other bytes and independent edits.
Parent model prompts and tools are not changed.
This is configuration isolation, not an OS sandbox or proof of semantic correctness.

Eligible text is global `AGENTS.md` and `.md`/`.txt` files under `prompts/` or `skills/`.
Global `settings.json` follows the existing strict JSON, numeric, coupled-field, unknown-field, and machine-local-field policies. With Autonomous sync enabled, Pi Sync treats `packages` differently from other arrays and nested objects, which remain atomic:

- Pi Sync matches packages by source identity. When an npm package is present on both sides with different explicit SemVer versions, the higher version wins, even if one side is unchanged from the verified ancestor. No registry lookup occurs. Equal SemVer precedence preserves a one-sided source edit but requires atomic selection for divergent edits.
- Per-package merging requires matching filters and unchanged non-npm entries across the local, remote, and ancestor versions. One side may change the ordered npm identity list, or both sides may make the same change. Conflicting order or membership changes require atomic selection to preserve insertion positions and resource precedence.
- Changed Git refs and local path aliases require atomic selection rather than merging them as separate sources. Delete/upgrade conflicts, duplicate identities, incompatible filters, version ranges, and tags also retain atomic selection when deterministic merging is not possible.
- An existing local or remote array keeps its JSON spelling if it matches the merged result. Accepted settings files keep their original bytes unless Pi Sync must replace `packages`; then only that value changes.

The model does not resolve code/scripts, keybindings, binaries, unknown formats, session histories, deletion/modification conflicts, path collisions, or session-root transitions.
Existing deterministic merges still follow their own explicit settings.
Unsupported or refused groups remain unresolved; only an explicitly enabled `partialSync` policy permits progress around them.
Preserving versions does not mean a conflict is resolved.

A verified accepted ancestor is required.
Enabling Autonomous sync cannot recover historical ancestor bytes that were never retained.
If the original accepted bytes are still available on both sides, a conflict-free sync can seed the text ancestors for future runs; otherwise use the existing reviewed recovery flow rather than inventing a base from current edits.

Bounds are 8 KiB per input file, 16 conflict paths/units, 24 KiB of serialized model evidence, 16 KiB of candidate output, 8,192 maximum output tokens (or the selected model's smaller positive output limit), and one provider request per candidate attempt. A separately confirmed refusal retry can request the same candidate evidence again.
An unknown model limit of zero retains the resolver cap; invalid limits pause before disclosure.
Each resolver has a 20-second deadline that also cancels its validation and reservation prerequisites where cancellation is supported; each startup attempt has a 30-second deadline. Cleanup drains owned work and can take additional time. An atomic reservation or file replacement cannot be undone after publication.
At most two candidate requests are made during one triggered flow when remote commit competition changes the plan.
Provider retries are disabled.
Invalid output, detected stale evidence, missing model/auth, or recovery uncertainty pauses the flow rather than forcing acceptance.
These limits are not an exact currency spending cap; in-flight disclosure or charges cannot be undone by cancellation.

The existing possible-secret scanner always checks model evidence, even when `skipSecretScan` permits uploads without scanning.
It is a heuristic, not a guarantee that all secrets are detected.
Do not enable Autonomous sync for content you cannot disclose to the selected provider.
Provider errors and model reasoning are not copied into status or persistent records.

Pi sessions sharing one agent directory use one local resolver claim.
Other sessions can report deferred without another model request.
Inference does not hold the normal sync operation lock; commit rechecks settings, claim ownership, model identity, local bytes, baseline and remote revision.
Foreground work, replacement, reload and shutdown cancel/drain the owning task.
Another process rechecks authorization before requests and commit; disabling in that process cannot recall an already submitted request.
A dead owner's claim can be replaced on a later trigger; unreadable ownership is retained for review.
No live claim is removed just because it is old.
Claim creation and cleanup share a short-lived cross-process guard.
Cleanup does not need the normal operation lock, so another long-running transfer does not retain a completed resolver's claim.

Private claim and content-keyed candidate records reside under `<state-root>/agent-resolver/`, outside snapshots, with private permissions.
Candidates can be reused only for matching evidence, policies and model identity, and are validated again.
They can contain merged text; retain them as private data.
Different candidates are retained without automatic retention pruning.
Ordinary **Sync now** and `/sync sync` reuse a valid cached refusal without another provider request.
The manager's **Retry refused model result…** action opens any required automatic-transfer review inline, then separately reviews the setup, destination, conflict paths, selected model, disclosure and cost before one fresh request for that exact refusal. Automatic-transfer approval does not confirm the model request.
It requires foreground TUI/RPC, Autonomous sync, an accepted baseline and no pending journal; use ordinary Sync now or reviewed recovery first when those prerequisites are absent.
Changed evidence, settings, model, session or cached bytes invalidate the review without disclosure.
A repeated refusal, invalid response or failed pre-publication replacement retains the original result.
A complete validated result replaces the active candidate only after the original refusal is archived privately in the same directory.
These archives use the existing candidate format and remain retained; no settings or accounting format migration is added.
Cancellation cannot undo an already committed replacement or provider request.
The action does not reset automatic accounting and never runs from background polling; no new textual command or flag is provided.
When partial sync is off, known unsupported groups stop before inference rather than paying for a result that cannot complete the transfer.
Duplicate provider billing remains possible at crash boundaries.
Corrupt or unsafe records block reuse rather than being overwritten blindly.

Pi-sync's cross-process operation lock excludes other pi-sync transfers, not arbitrary writers.
Pi file mutation queues coordinate participating writers only within one process.
Checks near rename reduce stale writes but do not provide an atomic compare-and-swap against another Pi process or editor.
Session JSONL is not rewritten by the model; other active session writers remain subject to the existing protection limitations.
Do not use Autonomous sync as a guarantee of lossless live editing.

Turn Autonomous sync Off to prevent subsequent requests and invalidate pending authorization.
Keep backups, snapshots, conflicts and pending journals; disabling does not undo completed work or erase history.
Unknown publication outcomes use the existing journal reconciliation and never authorize blind republishing.
Pending journals can be reconciled on a read/check/write/verify backend because recovery does not publish.
New autonomous transfers still require conditional or lease-protected publication; turn Autonomous sync Off before a reviewed manual transfer on a weaker backend.
If recovery is blocked, retain evidence and use the existing reviewed recovery routes.
Finish/reconcile pending merge journals before a downgrade.
No Pi core changes or other extension are required.

</details>

<a id="experimental-continuous-sync"></a>

### Daemon lifetime and unattended permission

**Retired:** Pi Sync runs in Pi's process. It does not start a daemon or use IPC, and retained after-exit grants confer no permission. `/sync daemon` only shows retirement guidance. Older releases can still act on preserved settings and grants. Before upgrading, [close old Pi processes and stop and verify the old owner](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/daemon-retirement.md).

<details>
<summary>Legacy daemon authorization (not supported by this release)</summary>

Existing Automatic, Autonomous, and Continuous consent does not authorize zero-client work. `/sync daemon allow-after-exit` requires Autonomous and Continuous to be enabled, then separately reviews the setup, selected private content, recurring costs, and independently available provider/model. `/sync daemon revoke-after-exit` stops new unattended work. Setup changes invalidate the saved digest. Changing an interactive client’s model, working directory, or session-directory binding revokes older unattended grants; reverting that binding does not restore them. Reopen the review to grant permission again. A valid grant for the active setup keeps service lifetime under the existing fingerprint and binding rules without granting new work permissions. A grant for another setup, a revoked grant, or a stale fingerprint does not. Temporary provider or backend unavailability does not itself revoke a valid grant. Lifetime checks do not call a model, contact a provider or storage, or execute credential commands.

The standalone model host uses the agent-root `auth.json`/`models.json` through public Pi SDK APIs and the environment captured at service launch. Credential commands run non-interactively from the canonical agent root. Parent-only providers/accounts and runtime keys are not copied; unavailable capabilities retain conflicts rather than selecting a fallback. Restart after changing the service environment. Neither the parent conversation nor its tools are sent to the resolver.

A failed consent write blocks automatic work in that service instance. Uncertain consent publication, failed revocation, or cleanup failure keeps the owner paused with evidence retained. Automatic exit or implicit restart must not clear that barrier and restore an older persisted grant. Repair persistence and use the existing repair/revocation path before an explicit restart; do not assume a failed write changed the retained consent file. Cleanup failure is not successful exit. `stop` and `restart` drain compatible work and never replace an uncertain or incompatible live owner silently. See [migration, diagnostics, and rollback](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/daemon-migration.md).

</details>

### Continuous sync

**Retired:** `sync.continuous` has no effect. Pi Sync no longer watches files or polls storage for recurring transfers. Preserved scheduler records do not authorize work. Use reviewed **Sync now** or [startup and shutdown actions](#startup-and-shutdown-actions).

<details>
<summary>Legacy Continuous sync behavior (not supported by this release)</summary>

`sync.continuous` is an optional per-setup boolean that defaults to `false`.
Open **Settings → Continuous sync** after enabling Autonomous sync. For directory scope, the review shows session opt-in separately from path rules.
RPC users can opt in by explicitly setting this field to `true`.
Existing Autonomous sync consent does not enable recurring requests.

The separate review names the setup, storage connection, destination, included paths, recurring costs and automatic writes.
The service uses the participating idle clients’ matching independently reproducible model binding; differing bindings pause automatic work.
The save uses the existing atomic settings writer.
Cancellation after the final publication check cannot undo a committed save.
Reopen Settings to read the saved value.

#### Activation and ownership

Monitoring starts at an eligible TUI/RPC session startup, after awaited local transaction recovery, or after a foreground `/sync` command or manager closes.
It replaces the duplicate one-shot startup transfer, not the legacy shutdown policy.

Turning Continuous sync off stops its work without disabling Autonomous sync.
Turning Autonomous sync off also stops monitoring; a saved Continuous sync On value remains ineffective until Autonomous sync is enabled again.

A control-file change during monitoring is detected by a watcher or the five-second local control check.
If monitoring is already off, external enablement requires the next session start or a foreground `/sync` command.
Print/JSON do not launch a service. If one already exists, they attach passive session facts and pause its automatic work until that client leaves.
For that release's service lifetime and after-exit permission, see the [legacy daemon guide](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/daemon-migration.md#lifetime-is-not-consent).

Upgrade all Pi processes sharing an agent directory before enabling Continuous sync.
Older releases do not implement its election or automatic accounting.
One detached service coordinates participating clients sharing the same canonical agent directory and reuses the engine’s scheduler lease, watchers, and request accounting.
Clients do not run a second transfer scheduler.
Each computer has a separate scheduler.
Remote conditional publication and revision checks remain authoritative across computers.
The lease does not exclude arbitrary editors or writers in other Pi processes.

Agent work, foreground commands, replacement, reload and shutdown cancel and drain owned work before handoff.
Idle work resumes through `agent_settled` or a later eligible check.
A busy session does not retain leadership indefinitely.
Completed atomic writes or remote commits remain committed even when cancellation occurs later.

#### Detection, retries and safety blocks

Local hints wait for one quiet second.
Remote and local snapshots are checked every 60–66 seconds.
Missing roots, atomic replacement, unsupported recursive watching and watcher errors retain periodic fallback.
Only selected content and control settings generate hints; private caches, backups and scheduler state are excluded.

Local changes and retries can cause extra remote requests between polls.
Cycles do not overlap.
Each cycle has a 30-second deadline plus underlying cleanup.
Changes during a cycle coalesce into one later fresh inspection rather than a queue of stale commands.

Known transient network/server errors, rate limits and proven pre-publication local/baseline/remote freshness races retry from five seconds with exponential backoff, bounded jitter and a five-minute cap.
Valid server Retry-After delays are capped at five minutes.
Backoff survives restart and is reset by successful work or relevant configuration changes, not every file event.

Authentication, permissions, disk errors, invalid settings, unsafe evidence and unknown errors stop automatic transfer.
Relevant repair, changed evidence or an explicit Sync now action can permit a fresh attempt.
Corrupt private records are retained, not replaced with defaults.
Local prerequisite checks can detect a repair without network/model work.

Blocked conflicts are inspected for changed evidence, but unchanged refusal/invalid output does not spend another model request.
Opaque Pi assistant errors and Git failures without structured transport evidence are not classified from text.
Select an available model, repair access, or use the existing review routes as needed.

Missing baselines, changed selection/local-field rules, unsupported conflicts and weak publication capability remain safety blocks.
Code, session histories, deletion conflicts and path collisions are not model-resolved.
Existing explicit partial-sync policy alone permits independent progress.
No background confirmation dialog or automatic resource reload is added.

#### Request limits and private records

The existing per-flow candidate limit, 20-second resolver deadline, input/output bounds, tool/resource isolation and mandatory disclosure scan still apply.
Cached candidates must pass current evidence checks before reuse.

Before each automatic provider dispatch, Pi Sync reserves a request in private durable state.
Timeouts, cancellation after reservation and uncertain dispatch outcomes consume that reservation.
Automatic requests are limited to:

- Two for the same candidate evidence/model contract, across process restart and ownership handoff.
- Two per replica binding in a rolling 15-minute window, including requests for different candidate keys.

A refusal or invalid output blocks unchanged evidence rather than requesting another completion each poll.
When the rolling window is full, Status shows the next eligible attempt.
Checks, conflict-free transfers and journal recovery can continue without another model request.
When the candidate's two automatic attempts are spent, waiting does not restore them.
The explicit **Sync now** / `/sync sync` path retains its existing per-flow limits; it does not erase automatic accounting and continues to reuse cached refusals.
Use changed evidence, the separately confirmed **Retry refused model result…** action for a current cached refusal, or an existing reviewed recovery route as appropriate.
Opening Status never reserves requests or clears limits.

These limits are not a currency spending cap or an exactly-once billing guarantee.
Candidate accounting has a 128 KiB storage bound.
A full record blocks work instead of pruning counts and silently granting more requests.

Private records under `<state-root>/continuous/` hold versioned owner/binding metadata, coalesced intent, hashes, safe error categories, timestamps and request counts.
They contain no raw credentials, provider errors, reasoning or duplicate conflict text.
The binding uses the canonical agent root and setup/destination identity; state-directory migration does not reset accounting.
POSIX records are private and use temporary-file-plus-rename publication.
Keep the directory as private evidence; do not delete it to repair a transfer.

#### Status, recovery and downgrade

The existing raw status key shows waiting, checking/syncing, scheduled retry, another local owner, or a stable blocked reason.
A compatible Statusline uses the [quiet presentation described above](#status-display); normal hidden standby does not mean monitoring or another owner's work has stopped.
The manager shows cached observations and safe next actions; use `/sync daemon status` for current daemon ownership.
Status also shows normalized rolling-window usage, the next window allowance, exhausted-candidate counts, serialized accounting bytes/capacity and on-disk bytes.
Window allowance is not dispatch permission: candidate, capacity, ownership and safety checks still apply.
Status normalization affects only the detached read; it does not expire durable calls, reserve requests, create private directories or reset limits.
The scheduler owner's model is reported as unavailable rather than inferred from the observing session.
A full or unverifiable record is not unused allowance; retain it and use reviewed repair instead of deleting accounting.
Notifications are deduplicated by error/evidence/configuration.
Status may itself need network access for its existing remote check, but does not call the model.

Pending journals are reconciled before new work, including a newly uncertain publication.
Recovery never blindly republishes.
An unchanged recovery block is not repeatedly applied.
Preserve journals, backups and unresolved versions when proof is unavailable.

Turn Continuous sync off and drain its owner before downgrade.
Reconcile pending transfers with the current release.
Existing Autonomous sync and shutdown preferences remain separately effective.
Private scheduler records are separate from baseline/journal formats and remain retained; no automatic filesystem rollback or state migration is performed.

For implementation evidence and test scope, see [Continuous sync verification](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/continuous-sync-verification.md).

</details>

### Settings field merge and machine-local fields

`sync.mergeSettings` is an explicit opt-in, defaults to `false`, and is available through **Settings → Merge settings fields** for the current setup.
With a verified accepted ancestor, global `settings.json` root fields merge conservatively: absent differs from null, arrays/nested objects are atomic, and provider/model and other coupled fields form one unit.
Unknown fields are preserved.
Pi accepts plain UTF-8 JSON with an optional BOM, not JSONC; duplicate/prototype-sensitive keys, invalid encodings, migration-dependent syntax, and over-bound inputs require directional review.
Field merging and nonempty portable projections also refuse unsafe integers, nonfinite numbers, and numeric literals that change mathematical value when serialized through JavaScript; they never round those values into an accepted edit.
`keybindings.json` remains file-level because alias and matcher semantics need a separate strategy.

`sync.localFields` is an explicit sorted string array of whole global `settings.json` root field names, not a heuristic or project override.
Example: `"localFields": ["shellPath"]`.
Coupled fields must be excluded together.
Selected-path setups with nonempty rules must include `settings.json` in `sync.include`. Directory-scope setups must omit `sync.include` and can configure local fields without it. Path rules still govern whether `settings.json` syncs, and nonempty field rules require that exact file spelling if it is synced. Absent or explicitly empty rules remain valid for either scope.
Settings asks for confirmation before saving changes to these rules. An explicit array requires settings version 4 or later, and editing the rules does not downgrade an existing settings version.
Absent rules keep a setup nonportable, including unrelated setups in a version-4 document.
An explicit array opts that setup into at least snapshot version 2; exclusion-enabled selected-path setups retain version 4, and agent-directory scope retains version 5.
`[]` after rule removal retains this reviewed opt-in and differs from absence.
Older clients must refuse portable data rather than replace local-only values.

Portable projections normalize remote JSON deterministically while local overlay preserves unaffected local member/value bytes and excluded values or absence.
Accepted hashes and ancestors use that same projection; compatible noncanonical remote JSON does not create a false local change.
Recovery verifies both recorded projections in canonical form while retaining the original physical bytes and exact checksums.
Pull and rollback bind settings writes/deletions to the reviewed raw-file hash or absence under Pi's mutation queue, including transaction backup preparation; a newer excluded value causes refusal rather than overwrite.
A portable whole-file deletion is allowed when no excluded root field is present; a present excluded value (including null) or unsupported local document blocks deletion for review.
No override file is loaded and no resources are automatically activated.
Portable remote snapshots must actually omit every declared excluded root field; inconsistent or unsupported settings documents fail closed before acceptance, without displaying payload values.
Policy-only changes remain visible in status/startup inspection even when bytes are unchanged.
Excluded data can remain in old remote versions and local backups; removing a rule can make it publishable or replaceable again.

Changing rules blocks ordinary/background merge until a reviewed directional migration.
To change the authoritative remote rules, use `push --force` from the authoritative machine first.
`pull --force` may adopt a changed accepted policy only when the configured rules already match the remote; it never rewrites remote policy and refuses a mismatch before review or mutation.
Rollback requires its historical snapshot to use the configured rules; it refuses mismatched history instead of deleting newly portable local values.
Use authoritative `push --force` to migrate from current local bytes, then choose matching history.
A rollback that overwrites a different current-head policy requires the same additional observable TUI/RPC migration confirmation even with `--yes`.
Cancellation, changed bytes/settings/head, and invalid files prevent acceptance.
Inspect `/sync diff` first.
Configure the same portable rule set on every receiving machine; other local values may differ.
Rule names, not credential values, appear in review.

Accepted ancestors are private, hash/identity-bound, bounded records below the denied state directory.
Capture occurs after accepted directions or journaled merge; cache staging precedes state acceptance, and previous ancestors survive failures until completed journal retirement permits pruning.
Missing/corrupt cache never invents a baseline from current data or assumes remote retention.
Preserve unknown/corrupted or nonprivate records and pending journals for manual review; pruning applies the same storage/schema/byte validation as reading.
Journal identity distinguishes absent and explicit empty policies.
Integrity validation uses the journal's recorded rules, so intact old-policy journals remain readable after a settings change; ordinary replay still rejects mismatched current rules, while a reviewed force push or pull may archive a legacy path-policy journal.
Older absence-conflating journal identities fail closed and remain available for an explicitly reviewed force direction; do not downgrade portable setups.
To return to an older client, first use this version to review rule removal and publish a complete nonportable copy to a separate version-3 setup, with Pi closed during the change.
Never reinterpret portable snapshots with an old binary.

### Content merge and partial progress

`sync.mergeContent` and `sync.partialSync` are independent opt-in booleans, both default `false`.
The owning **Settings → Content merge / partial progress** setting offers Off, Merge only, Merge + partial, and Partial only and confirms an explicit upgrade to at least settings version 5.
Use a supported settings version of at least 5 (at least 7 for agent-directory scope).
Partial publications retain snapshot version 4 for exclusion-enabled selected paths, and version 5 for agent-directory scope.
Settings version 5 retains the portable-policy behavior of version 4; moving from a legacy setup can require the existing separately confirmed directional policy migration.
Disabling options retains the schema and recovery evidence.

Content merge initially supports global `AGENTS.md` and `.md`/`.txt` prompt/skill resources.
Strict UTF-8, 1 MiB/file and a four-million-cell complexity bound apply.
BOM, CRLF/LF and final-newline bytes are not silently normalized; unsupported/binary/oversized input remains a file conflict.
Output never includes conflict markers.
JSON/keybindings/executable resources are not treated as generic text; settings has its separate strategy.
A clean line merge is not proof of semantic correctness.

Same-session content merge accepts only complete validated Pi v3 histories with exact immutable byte prefixes and comparable local/remote extensions.
It rejects malformed/partial records, migrations, identity/header changes, duplicate ids, broken parent references, compaction rewrites and divergent appends.
Loaded session files and their aliases are protected when Pi Sync knows their active paths. This protection does not discover processes that do not register.
Nothing resumes a pulled conversation.

Partial progress stores per-path accepted hashes separately from the observed remote head.
Withheld local versions remain local; the complete published snapshot retains the observed remote versions, never omission/deletion.
Their previous verified ancestors survive staging and restart.
Resource and collision groups defer together when independence cannot be proved; partially conflicted JSON and sessions remain atomic.
Publication/apply/baseline is journaled, and a changed head replans only proven pre-commit attempts; unknown outcomes preserve evidence.
Older codecs refuse version-3 partial snapshots and older settings readers refuse version 5, so do not collapse state for downgrade.

`/sync conflicts` (also the conditional main **Review unresolved conflicts** action) shows private versions only when requested, in TUI or paginated RPC.
It rejects confirmation/force bypass flags, reviews an entire group, then separately asks for local or remote authority.
It revalidates the reviewed artifact fingerprint, group versions, baseline, configuration, ownership and current observed head before apply; stale/cancelled review performs no transfer.
The manager always reports unresolved groups and the observed head separately from **Last applied snapshot**.
Repeated unchanged conflicts retain one stable opaque identity rather than creating more evidence or modal reviews.

Artifacts are private immutable records below denied state storage with a 192 MiB/record cap; accepted ancestor records use the same bound, and actual content strategies have smaller limits.
Unresolved and unknown/corrupted evidence is never automatically removed.
Completed cleanup retains the newest 32 **proven-common, unreferenced** artifacts; pinned files remain even if other groups in the same record completed.
Total evidence can exceed those bounds across unresolved/unknown records: inspect it manually with Pi closed rather than deleting pending evidence.
This is not remote-history erasure.

Do not run older binaries against version-5 setups or pending journals.
To downgrade, drain work, resolve/review every withheld group with this version, retain evidence, and create a separately reviewed complete copy in a distinct version-3 setup.
Disabling partial sync with unresolved state blocks ordinary sync until it is re-enabled or an explicit force direction accepts a complete selected version.
No watcher/debounce/polling optimization is enabled: content revalidation is preferred over treating revision equality as authority.
See the [implementation and recovery audit](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/content-merge-audit.md).

### Unsupported old settings and recovery

Version 1, version 2, and non-empty unversioned documents are unsupported after the version 3 schema reset.
Pi Sync does **not** migrate, partially interpret, downgrade, or overwrite them.
Pi Sync stops automatic work and reports the settings error without displaying secrets.

Recovery:

1. retain the old file byte-for-byte;
2. move it aside manually;
3. run the setup manager to create a supported settings file;
4. review **Storage location** in **/sync → Settings**, inspect file differences with `/sync diff`, and review the first pull or push;
5. restore the retained file and a compatible older package only if rolling back.

If your processes reject a newer settings version, keep the document and use a compatible Pi Sync release. Neither [clearing transfer size limits](#transfer-size-limits) nor [disabling startup and shutdown actions](#legacy-setups-and-upgrades) downgrades the document. Do not use the recovery steps above to replace a newer document.

Malformed, invalid, unsupported, symlinked, or concurrently changed documents remain untouched.
Failed UI saves keep the previous file and displayed/effective state.
