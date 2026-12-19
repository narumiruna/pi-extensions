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

Explicit setup creates the file atomically. On POSIX, Pi Sync creates and replaces it with mode `0600`.
Do not save changes from an external editor during a Pi Sync settings operation. Do not relabel malformed or unsupported settings to bypass validation.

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

Choose **On startup** and **On shutdown** independently in **/sync → Settings**. Saving does not start a check or transfer.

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
Compare content rules separately from file contents.
**Storage location** edits the current setup's coordinates. Before editing a shared connection, review all affected setups.
Escape closes the screen without undoing successful saves.
Selecting an **On startup** or **On shutdown** action saves immediately without a separate review. For [legacy setups](#legacy-setups-and-upgrades), selecting either action saves both.

The main menu shows cached status separately from transfer, inspection, and management actions. **View differences** (`/sync diff`) reads current file differences only when selected. In TUI, select an entry to inspect one text diff; RPC shows the file summary. It works with Debug mode off and is not a comparison against the last sync. To combine independent edits, open `/sync` for the same setup and choose **Sync…** in the TUI or **Sync now** in RPC. If you need both versions and cannot merge them, cancel rather than forcing one side to replace the other.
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
Use separate relative folders or prefixes for independent setups sharing storage.
Manually written documents still require an explicit non-empty `storage.path`; use `./` rather than an empty string for root.
Git branches are exclusively managed by pi-sync; an existing branch containing unrelated files is rejected rather than overwritten.
Git filenames can contain U+2028 (line separator) or U+2029 (paragraph separator). If an older client reported a malformed tree after Push, check the existing head with an updated client. These characters do not require a new publication.
When adding a setup, locally configured destinations are checked before content selection and review, including equivalent connection aliases.
An occupied destination requires an explicit different path; Git requires a different branch because directories do not isolate publications on one branch.
This check does not contact the server or discover setups configured only on other machines.

Set `sync.scope` for directory scope, or set `sync.include` for selected paths. **Join an existing remote** starts with sessions and both [automatic actions](#startup-and-shutdown-actions) off, then reviews the remote policy without transferring files.

R2/S3 requires an explicitly entered existing bucket and never creates one.
Saving setup or connection settings does not transfer files.

Stale reviews and invalid settings files require reopening or repairing current settings rather than overwriting them.
A separately saved connection remains if the surrounding Add setup flow is cancelled.

**Edit storage location…** changes only bucket, branch, or path.
Use **Settings** for the current setup's content and automatic actions; editing another setup's coordinates does not make it current.
A referenced connection cannot be removed.
The current setup must be switched before removal when other setups exist.
Removing the last setup is allowed; local removal never deletes remote history.

The global **On setup switch** setting persists as `onSwitch` and applies whenever any setup is made current.
It accepts:

- `ask-before-pull` — switch, then ask in TUI whether to start a reviewed pull;
- `pull-after-switch` — require observable UI and start the normal reviewed pull;
- `switch-only` — switch without reading or applying remote content.

### Status display

Use **/sync → Settings → Show sync status** to change the display immediately for all setups. Hiding the status text does not hide TUI review widgets or TUI/RPC notifications.

Pi Sync also publishes optional semantic metadata through the [extension-neutral status protocol](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-statusline/docs/extension-status-protocol.md).
This is not permission to sync, change retry policy, or erase recovery evidence.

Use the manager and [local troubleshooting](#local-troubleshooting) to inspect recovery requirements rather than treating a short marker as a complete diagnosis.

<a id="debug-startup-timings"></a>

### Debug mode

Use **/sync → Settings → Debug mode**. There is no project or environment override.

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

With Debug mode on at session start, TUI reports stay in session history even after you disable debugging. They do not enter model context. RPC reports are notifications. Print and JSON modes, manual transfers and shutdown work do not produce startup reports.

Use the total for each flow. Nested stages overlap, so do not add their durations. Totals include waits within the flow, not Pi's entire startup, the extension import or time queued for an idle transfer. If recovery fails before Pi Sync can read valid settings, a report may be missing.

### Secret scanning

**/sync → Settings → Skip secret scan** affects subsequent pushes for every setup, including automatic pushes. It does not bypass other checks or confirmations.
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
| **Another Pi process uses this agent directory** | If **/sync → Pull from remote** would discard local changes, you can review **Force pull…** with other windows open. **Yes, apply reviewed transfer** backs up local files and applies that review while protecting active sessions. Ordinary Pull, direct commands such as `/sync pull --force --yes`, and merges that write locally still require exclusive access. If blocked before writing, close the other Pi processes that use this agent directory and retry the intended action. To combine changes from both sides, open `/sync` for the same setup. Choose **Sync…** in the TUI or **Sync now** in RPC and review the new plan. Neither a diff nor a settings change is required. If Pi reports an unverified apply, preserve any journal and backups. For multi-window use, consider **On startup → Check only** and **On shutdown → Off**. See [waiting and recovery](#waiting-skipped-transfers-and-recovery). |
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

The agent-directory scan and projected result are limited to 64 MiB of content, 16,384 files and 65,536 visited entries. Include protected sessions and empty directories when estimating usage. `settings.json` has a separate 1 MiB limit for session routing. The scan does not lock out other writers. If local files change after review, reopen the transfer preview.

If Pi Sync cannot verify which files it owns or establish a stable creation time when required, preserve the journal, backups and remaining files for manual review. Unrecorded staging files can remain local and excluded from sync. Older journals do not gain ownership evidence when you upgrade; do not downgrade with a pending journal.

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

If the same transfer changes `sessionDir` and includes sessions, the backup covers the selected sessions in the original directory. Pi Sync checks them for edits. It stops if a selected session in the new directory would be overwritten with different content or deleted.

An empty array is valid.
It means no useful transfer is selected: **Sync now** reports the condition and does not claim that the setup is up to date.
Unselected content remains unmanaged locally and is preserved when republishing existing remote snapshots.

**Add custom path…** accepts a safe agent-relative file or directory even when it does not exist locally yet, allowing a new environment to select content that exists only in the remote snapshot.
Leaving the editor opens an exact Include/Exclude review with **Save changes**, **Discard changes**, and **Continue editing**; only reviewed Save publishes, while Continue preserves the draft and Discard/cancellation preserves the settings bytes.
RPC remains a read-only summary with the manual `sync.include` path.

A snapshot's selection can include missing paths. Do not infer the selection from the files present.
Use **Settings → Compare included paths** to review differences.
Cancelling the network check leaves the content list unchanged.
A settings save that has started its atomic replacement can still finish; later cancellation does not undo it.
Adopting the remote policy saves both the included paths and the exclusion rules without pulling files.
Adopting an explicit remote exclude policy also reviews the version-6 upgrade; adopting a legacy no-exclude list clears existing rules to `[]` without downgrading.
Its explicit Continue action starts a fresh **Sync now** route, while **Done** leaves the reviewed settings change saved without implying a file operation.
Keeping this device's list opens the reviewed force-push path and explicitly replaces the remote policy while preserving eligible unmanaged remote files.

Startup checks report an explicit remote-policy difference without applying it.
Pull, including forced pull, pauses on that difference rather than silently expanding local scope.
For legacy snapshots without an authoritative selection, discovery is read-only and partial. It cannot recover which missing paths were selected or which files were preserved as unmanaged content.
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
Save upgrades a selected-path setup to at least version 6 without starting a transfer. In RPC, this review is read-only.

Pi may still need to read its session-directory configuration to resolve a session root.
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

Saved limits apply to future transfers. Each device counts uncompressed selected content in each side's proposed result, including any merges and protected sessions it keeps. Do not include transport encoding, backups, History or preserved out-of-scope files in the estimate.

A violation blocks the transfer, including automatic work and rollback. Neither `--force` nor `--yes` bypasses it. Scan, decode, merge and backend limits can stop work earlier.

Use `/sync diff` to inspect the difference or policy mismatch. For example, if `skills/local-cache/` makes `skills/` exceed an 8 MiB directory cap, exclude `skills/local-cache` in Settings. Check the new selection, then use `/sync push` and confirm the reviewed direction if this device is authoritative. Review any policy replacement separately; a legacy policy mismatch can require a reviewed `/sync push --force` without `--yes`. If the remote is authoritative, use a reviewed `/sync pull` with an applicable selection. Previous remote versions remain in History; Pull keeps its local backup, so a compliant source can replace larger managed destination bytes without losing the restore point.

Read-only reviews remain available. A new limit does not prevent verified reconciliation of an already committed transfer. A pending local-only merge can still be blocked: matching local files do not prove that the interrupted transfer wrote them. When a limit is on, local-only merge recovery also stops if it finds new or changed included files outside the journal's recorded images. Keep the settings, backups, and journals. Review the limits and verify the local and remote snapshots with a compatible Pi Sync release before retrying. Turning both limits Off restores the previous size policy for future transfers without lowering the settings version or rewriting history.

<a id="automatic-startup-transfer"></a>

### Waiting, skipped transfers and recovery

For example, consider the [Git setup](#complete-version-10-example) with **Pull only** on startup and **Sync** on shutdown.

1. **Waiting at startup** (TUI: `Sync deferred`; RPC: `sync waiting` and one informational notice). If another registered Pi uses this agent directory and the plan needs local writes, Pi Sync defers the entire **Pull only** or **Sync** transfer. It does not publish, save conflict progress, create a backup or journal, or advance the baseline. This also applies to legacy **Startup transfer**. An upload alone does not need this delay.
2. **One possible retry.** The wait lasts 30 seconds from the first deferral. Only an idle event (`agent_settled`) in the same session can start a retry. If another Pi is still present, Pi Sync waits without contacting storage or extending the deadline. There is no polling. Closing a window alone does not trigger a retry. With no eligible event, the hint expires and nothing runs. An eligible retry has its own 30-second limit and checks the current baseline, local files, remote version, and policies again. It cannot queue another attempt. Opening `/sync`, cancellation, a setup or policy change, session replacement, reload, or shutdown ends the wait. Uncertain ownership or pending recovery requires review. A retry never replays a local transaction or merge journal, even for legacy setups.
3. **Skipped on quit.** Shutdown **Sync** does not wait for other windows, retry, or fall back to Push. If two windows quit together, both can skip. Pi Sync sees only registered Pi processes, including those in other projects that share the agent directory. This is not a guarantee that the last window syncs.
4. **Review or recovery.** A manual two-way sync that needs local writes stops before publication if another registered Pi uses the directory. It never queues your confirmation. For a transfer refused or skipped before writing, leave one Pi open and retry the intended action. `/sync diff` only compares files. It does not release a lock or apply a merge. If another process appeared after publication or partway through local writes, the transfer may already have changed data. If you see `sync recovery` or a warning about an interrupted write, keep the journal and backups. Verify the interrupted transfer with a compatible client before retrying. A pending journal is not permission to publish under **Pull only** or to start an exit transfer. See [merge recovery](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/merge-implementation-audit.md).

If Pi Sync cannot verify the process identity in a valid registration, it keeps the session paths protected. You can still switch or fork sessions. Pi Sync blocks managed local writes and does not schedule a retry for an unverified process.

Pi Sync sets a separate 30-second deadline for shutdown work, but Pi can exit sooner. For example, Pi 1.9.0 allows only 5 seconds for shutdown after losing its terminal. If you need to verify a transfer, run it before you quit. Deadlines cancel work; cleanup can take longer.

An automatic transfer never reloads resources. Reload or restart explicitly when ready. For a fresh baseline-relative comparison, ask Pi to recheck in [Debug mode](#debug-mode).

#### Unchanged transfer fast path

An unchanged startup **Sync** can skip downloading a previously accepted snapshot. This is not a fresh verification of that snapshot's contents. A directional Push or Pull can require one full automatic sync before the shortcut applies.

Manual sync and partial sync keep the full check. Even without unresolved groups, partial sync may need to upgrade the snapshot format or maintain partial state.

<a id="experimental-agent-mode"></a>

### Autonomous sync

**Retired:** `sync.agentMode` has no effect. Use reviewed **Sync now** or [startup and shutdown actions](#startup-and-shutdown-actions). Existing conflict evidence and journals remain available for reviewed recovery. See [daemon lifetime and unattended permission](#daemon-lifetime-and-unattended-permission) for upgrade precautions.

<details>
<summary>Legacy Autonomous sync behavior (not supported by this release)</summary>

In releases that supported Autonomous sync, enabling it could authorize automatic publication, replacement or deletion of selected files and paid disclosure of conflict content to the selected model provider. `--yes` did not authorize model disclosure. Disabling Startup transfer alone did not revoke that permission. A completed settings save could survive cancellation or session replacement.

If a legacy daemon rejected a model, compare the host and daemon catalogs and authentication sources. Choosing an older model ID alone did not fix a mismatch. The resolver's separate conversation was not an OS sandbox or a guarantee of semantic correctness.

When reviewing old results, note that the resolver could choose whole groups of settings or replace overlapping text edits. Code, not the model, could select a higher explicit npm version, even over an unchanged side. Package order mattered for resource precedence. Review a preserved conflict as unresolved, not as a successful merge.

A verified accepted ancestor is required.
Enabling Autonomous sync cannot recover historical ancestor bytes that were never retained.
If the original accepted bytes are still available on both sides, a conflict-free sync can seed the text ancestors for future runs; otherwise use the existing reviewed recovery flow rather than inventing a base from current edits.

The resolver's request and output limits were not a spending cap. Cancellation could not undo a provider request or charge. Even with upload scanning disabled, the model disclosure scan was mandatory but could miss secrets. Do not use an old release with Autonomous sync enabled for content you cannot share with the provider.

Do not clear a resolver claim based on age alone. Preserve unreadable ownership records for review. Treat `<state-root>/agent-resolver/` as private: cached candidates can contain merged text, and refusal archives can survive a retry.

Ordinary sync could reuse a cached refusal. A separately confirmed retry could disclose the same conflict again and did not reset automatic accounting. Duplicate billing was possible after a crash. Preserve corrupt or unsafe records rather than overwriting them.

Locks did not exclude external writers. Do not assume lossless live editing. Disabling Autonomous sync did not undo completed work or erase history.

Keep backups, snapshots, conflicts and pending journals. Reconcile an uncertain publication before republishing or downgrading. Recovery did not require permission to publish. On a backend without conditional writes or leases, the old client required Autonomous sync to be off for a reviewed manual transfer.

</details>

<a id="experimental-continuous-sync"></a>

### Daemon lifetime and unattended permission

**Retired:** Pi Sync runs in Pi's process. It does not start a daemon or use IPC, and retained after-exit grants confer no permission. `/sync daemon` only shows retirement guidance. Older releases can still act on preserved settings and grants. Before upgrading, [close old Pi processes and stop and verify the old owner](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/daemon-retirement.md).

<details>
<summary>Legacy daemon authorization (not supported by this release)</summary>

Permission for work after the last client exited was separate from automatic sync. A grant could outlive a temporary provider or storage outage. Reverting a model or directory change did not restore a revoked grant. The service used its own launch environment, not the parent session's runtime credentials. Changes to the service environment required a restart.

Do not assume that a failed consent write or revocation changed the retained grant. Keep the owner paused and preserve the evidence. Repair persistence and review revocation before any explicit restart. Cleanup failure is not successful exit. See [migration, diagnostics, and rollback](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/daemon-migration.md).

</details>

### Continuous sync

**Retired:** `sync.continuous` has no effect. Pi Sync no longer watches files or polls storage for recurring transfers. Preserved scheduler records do not authorize work. Use reviewed **Sync now** or [startup and shutdown actions](#startup-and-shutdown-actions).

<details>
<summary>Legacy Continuous sync behavior (not supported by this release)</summary>

Older releases required separate consent for recurring requests and automatic writes. Enabling Autonomous sync alone did not give that consent. Cancellation could not undo a completed save.

#### Activation and ownership

In those releases, turning off Continuous sync did not disable Autonomous sync. Turning off Autonomous sync stopped monitoring but left the Continuous preference in place. Check both before using an older client.

One service coordinated clients sharing an agent directory, not other machines or arbitrary editors. For after-exit permission, see the [legacy daemon guide](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/daemon-migration.md#lifetime-is-not-consent).

#### Detection, retries and safety blocks

A missing watcher did not mean monitoring had stopped. Retries and local changes could cause extra requests between polls. Repeated file events did not clear backoff.

For blocked work, verify access and the selected model. Preserve corrupt private records. Do not infer a transient failure from opaque provider or Git error text, or assume that an unresolved conflict authorized partial progress.

#### Request limits and private records

Older releases limited the number of automatic requests. This was not a currency cap or an exactly-once billing guarantee. Cancellation, timeouts and uncertain dispatch could consume a reservation. Waiting for the rolling window did not restore a spent candidate's attempts. A manual sync did not reset automatic accounting.

Keep `<state-root>/continuous/` as private evidence. Do not clear it to obtain more requests or repair a transfer.

#### Status, recovery and downgrade

In older releases, an idle or hidden [status display](#status-display) was not proof of owner exit. A full or unverifiable accounting record was not unused allowance. Checking status could itself contact storage.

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

Local overlay preserves machine-local fields, including their absence. If one changes during Pull or rollback, review the new local file before retrying.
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

Preserve private ancestor records and pending journals for manual review. Do not infer a missing baseline from current data or assume the remote still has the original bytes. After a policy change, a journal can remain readable without being safe to replay. An explicitly reviewed force direction can archive an old journal; do not downgrade a portable setup.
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

Partial sync keeps the local and remote versions of unresolved files on their respective sides. A conflict under a selected directory such as `notes/` also withholds its other files. Independent changes outside the directory can still sync. Treat a partially conflicted settings file or session as a unit. Preserve evidence of an uncertain publication.
Older codecs refuse version-3 partial snapshots and older settings readers refuse version 5, so do not collapse state for downgrade.

`/sync conflicts` (also the conditional main **Review unresolved conflicts** action) shows private versions only when requested, in TUI or paginated RPC.
It rejects confirmation/force bypass flags, reviews an entire group, then separately asks for local or remote authority.
Reopen a stale review. Do not confuse the observed remote head with **Last applied snapshot**.

Keep unresolved, pinned or unrecognized evidence. The per-record and completed-record limits do not bound total disk usage. Inspect the private records with Pi closed rather than deleting pending evidence. Local cleanup does not erase remote history.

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
