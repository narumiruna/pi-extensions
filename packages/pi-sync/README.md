# ☁️ pi-sync — Sync Pi Settings Across Machines

[![npm](https://img.shields.io/npm/v/@narumitw/pi-sync)](https://www.npmjs.com/package/@narumitw/pi-sync) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Pi Sync synchronizes selected Pi settings and content across machines through Git, WebDAV, Cloudflare R2, or another S3-compatible store.

> **Upgrading from a daemon-based release?** [Stop the old owner and verify its exit](./docs/daemon-retirement.md) before loading this release on the same agent directory. Pi Sync does not stop or replace the old owner for you.

## ✨ Features

- Choose what to share across machines and what to keep local, down to individual settings fields.
- Review differences before replacing files, or merge independent changes in both directions.
- Reuse a storage connection across named setups and choose what each setup does at startup and shutdown.

## 📦 Install

```bash
pi install npm:@narumitw/pi-sync
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-sync
```

Build and try a local checkout from the repository root:

```bash
npm install
npm --workspace @narumitw/pi-tui-kit run build
npm --workspace @narumitw/pi-sync run build
pi -e ./packages/pi-sync
```

Extensions run with Pi's permissions, so install only packages from sources you trust.

Use a Pi runtime that satisfies this package’s declared peer floor. Installing an extension dependency does not upgrade a separately installed Pi runtime.

## 🚀 Quick start

In TUI mode, run `/sync` and choose **Set up sync**.

Use your own remote URL, endpoint, username, and credentials, not the displayed examples. Buckets and remote repositories must already exist. Protect the private settings file: it holds WebDAV usernames and passwords or app passwords, and R2/S3 credentials.

Review the destination carefully: `./` means the Git repository root, WebDAV collection URL, or selected R2/S3 bucket root. Use separate folders or prefixes for independent setups sharing a collection or bucket. For Git, use a separate branch even if the directories differ.

Choose **Recommended Pi settings** for a fixed list of selected paths. **Agent directory** can include future files unless excluded. Opt into sessions separately only after reviewing the [privacy risks](#-security-and-privacy). To **Join an existing remote**, match its scope and review its policy before enabling sessions or automatic transfers.

Before saving, review the destination and content rules. **On startup** and **On shutdown** both default to **Off**, even when joining an existing remote. Saving does not start a transfer. If the settings change during review, reopen setup and check the current values. A connection saved through **Add a new storage connection…** remains saved even if you cancel setup.

In **Selected paths**, `skills` selects files under `skills/`, not a sibling named `skills2`. A custom path such as `notes/` selects a directory only. If Pi Sync reports overlapping paths such as `notes/` and `notes/a`, keep only the directory or the specific file you want.

Git uses existing non-interactive SSH or credential-helper configuration and never stores Git credentials.
It owns the entire selected branch: use an empty repository or a new branch if `main` already contains unrelated content.
Git does not modify your local working tree.

For a new, empty remote, reopen `/sync` and choose **Push to remote** to publish your first snapshot.

## 🧭 Manager, conflicts, and recovery

Open `/sync` to check the active setup and storage path. The summary uses cached observations, not a live comparison. **Last applied snapshot** is an ID, not a timestamp; see **History** for the full ID.

Use **Sync…** (**Sync now** in RPC) to merge both ways. **Push to remote** uses this device's version for managed files; **Pull from remote** uses the remote version. These two actions transfer without another confirmation if they will not discard destination changes and all safety checks pass.

If either action would discard destination changes, including on first sync, choose **Review differences** to compare without transferring, or **Force pull…** / **Force push…** to review the exact changes and confirm replacement. Pull backs up local files before applying. Push preserves the previous remote version in **History**; see [Recover excluded files from History](#recover-excluded-files-from-history) for files the current rules no longer select.

You can keep unrelated Pi windows open for Push, Pull, Sync, and recovery. This applies to direct commands, the manager, and configured startup and shutdown actions. You do not need **Force** to share an agent directory. Pi Sync still [protects active sessions](#-backend-and-recovery-model).

While you decide whether to confirm a transfer, Pi Sync releases the operation lock. Another window can finish a transfer. When you confirm, Pi Sync tries to take the lock again and rechecks the plan. If another operation holds the lock, you get a busy message instead of a queued transfer. If the plan changed, review it again, even for **Force**.

Selecting a direction does not authorize background transfers or model use. For a pending journal from the retired ignore-file policy, follow the [manual recovery guide](./skills/configure-pi-sync/references/configuration.md#retired-ignore-file-policy).

Use **View differences** (`/sync diff`) for a read-only comparison, even with Debug mode off. In TUI, search and press Enter to open a file. The `−` lines are local and the `+` lines are remote, not a proposed transfer or changes since the last sync. Escape returns to the list; Ctrl+C closes the review. RPC shows a file summary.

To keep changes from both sides, choose **Sync…** for the same setup. Pi Sync checks the files again and proposes a merge when possible. If a conflict forces you to choose one side and you need both, cancel instead of overwriting either copy. You do not have to run `/sync diff` first.

Make the setup current before editing its preferences in **Settings**. **Storage location** changes only that setup's destination. Before editing a shared connection, review every affected setup. Back does not undo saved changes. If the setup changes while the manager is open, review the refreshed values before continuing.

Use **History** to review a rollback or [repair a missing WebDAV history entry](#-backend-and-recovery-model).

### Review transfer changes

For a merged **Sync now** transfer, review both sides and any unresolved groups. Check remote publication separately: a snapshot can be published even without file changes. Push removals affect the active snapshot, not retained history. For Pull and rollback, check case-variant path cleanup too.

Unlike Pi's native Yes-first confirmation, the TUI starts on **No, cancel**. To avoid clipping important information on short terminals, use Page Up and Page Down (or their configured bindings) to review the entire summary before selecting **Yes**. Review it again after resizing.

Open **View details** for the full path lists. Escape returns to confirmation; Ctrl+C cancels the TUI flow. RPC clients control visual selection and may require paging through details before approval. If the preview becomes stale, review the changes again. `--yes` does not bypass a required policy-transition review.

### Restore sync access

If an operation or its guard is active, wait and choose **Refresh operation status**. A manual transfer requests cancellation after 120 seconds of active work. This includes local recovery and lock operations. Only time spent waiting for confirmation is excluded. Shorter startup, shutdown, and backend deadlines still apply. Cancellation does not undo writes or force an unlock. Safe cleanup can take longer.

A new transfer can reclaim a supported lock only after acquiring the guard, confirming the owner has exited, and rechecking the lock and directory. Opening the manager does not remove locks. Older locks are eligible only for known operations that cannot publish. Unreadable or unverifiable locks require review. Lock age alone does not prove the operation stopped. On macOS, Pi Sync checks the guard directory itself even if the system clock moves backwards. If Pi Sync cannot open a new guard, it checks that the directory is still its own before removing it.

For manual removal, first verify that the operation stopped and close other Pi sessions that might be syncing. When offered, choose **Restore sync access… (recommended)**, review the local-lock-only confirmation, then choose **Remove local lock and continue**. If ownership changes or a guard is still expiring, wait and refresh. After the same verification, `/sync unlock --stale` provides a fallback.

**Unlocking does not resolve an interrupted transfer.** Keep the journal and backups. Run `/sync sync` for the affected setup to [check a pending publication](#-backend-and-recovery-model). Do not resend an uncertain write, even after a timeout, process exit, or reload.

### Resolve conflicts in the manager

After a sync establishes a baseline (the last accepted sync), use **Sync now** to merge independent changes. Unless you opt into [partial sync](#merge-and-partial-sync), one unresolved path stops the merged transfer.

If **Synced content differs**, compare the path policy separately from the files. Choose **Review synced content (recommended)** and **Review all paths (recommended)**. Check the order even when both lists contain the same paths.

- **Use remote content list** saves the reviewed selection and exclusions without pulling files. Choose **Done** or continue with a fresh transfer review.
- **Keep this device's content list and update remote…** requires a forced-push review. Check the [secret-scan setting](./skills/configure-pi-sync/references/configuration.md#secret-scanning) first.

For a file conflict, choose **Review differences (recommended)** before deciding which side to replace. **Keep local content and replace remote…** forces a push. **Use remote content and replace local…** forces a pull. On first sync, **Choose initial source** returns to the source choices without transferring. If the remote is empty, start by pushing local content.

Use interactive TUI review for a policy mismatch. RPC review is read-only; `--yes` is not a substitute for resolving the mismatch.

A startup **Review needed** notice is advisory: changes on both sides do not necessarily conflict. Open `/sync` for the reason. For a legacy remote without an authoritative content list, choose a direction explicitly before enabling automatic transfers.

In fullscreen TUI, click **Sync** to collapse or expand the widget, or open and close `/sync` to restore it with the keyboard.

<a id="-settings"></a>

## ⚙️ Settings

In a terminal with fewer than six rows, **Settings** shows the selected setting or, if nothing matches, the search field. If you resize the terminal while holding the mouse button, click again to change a setting.

Run `/sync` → **Set up sync** to create the private user file at `<getAgentDir()>/pi-sync.json` (normally `~/.pi/agent/pi-sync.json`). Use **Settings** for routine changes. Pi Sync's settings lock does not cover external editors. Version 1, version 2, and non-empty unversioned settings require manual recovery rather than automatic migration.

Existing setups keep their selected paths. Review [Agent-directory scope](./skills/configure-pi-sync/references/configuration.md#agent-directory-scope) before widening the selection.

<a id="debug-startup-timings"></a>

### Debug mode

Turn on **/sync → Settings → Debug mode**, then use `/reload` or start a new Pi session. In TUI and RPC, this also lets the model [recheck remote storage without a confirmation prompt](#-tools).

For local troubleshooting, check `<getAgentDir()>/pi-sync.log` (normally `~/.pi/agent/pi-sync.log`) for startup timings and outcomes. See the [Debug mode reference](./skills/configure-pi-sync/references/configuration.md#debug-mode) for old records and safe cleanup.

<a id="background-startup-checks"></a>
<a id="opt-in-automatic-transfer"></a>

### Startup and shutdown

In **/sync → Settings**, choose the [startup and shutdown actions](./skills/configure-pi-sync/references/configuration.md#startup-and-shutdown-actions) for the current setup. Selecting an action saves it immediately without starting a transfer. Press Escape in the picker to cancel. For example, use **Check only** at startup and **Off** at shutdown to see changes without transferring files. To upload changes only when you quit, use **Off** and **Push only**.

These actions run in TUI and RPC only. Session starts include new, resume, fork, and `/reload`. **On shutdown** runs only when you quit Pi. It works with or without sessions selected and never adds sessions. Setting both rows to **Off** does not disable file protection or required local recovery.

Before enabling automatic transfers, review a manual sync to establish a baseline and match the content rules. Automatic transfers can replace or delete selected files without a prompt. They never reload resources. If you need to verify a transfer, run it before quitting: Pi can exit before shutdown work finishes. After a transfer, reload or restart when ready and explicitly resume newly pulled conversations.

Another open window alone does not defer startup or skip shutdown. If a conflicting write defers startup, an eligible idle event in the same session can start one fresh attempt within the original 30-second startup budget. Opening `/sync` cancels the wait. Shutdown does not retry or fall back from Sync to Push. See [waiting, skipped transfers, and recovery](./skills/configure-pi-sync/references/configuration.md#waiting-skipped-transfers-and-recovery).

**Upgrading:** Existing setups keep their [legacy behavior](./skills/configure-pi-sync/references/configuration.md#legacy-setups-and-upgrades) until you select either action. This saves both actions for that setup. A legacy push requires sessions and can also run on new, resume, or fork. Startup choices marked **+ Push only on quit** also authorize uploads after you deselect sessions. To avoid this, set **On shutdown** to **Off** first. Before adding a setup or converting one, close or upgrade older clients using this agent directory. They cannot read any setup in a version 10 settings file. The upgrade does not change remote snapshots.

<a id="experimental-agent-mode"></a>

### Autonomous sync

**Retired:** Pi Sync no longer runs Autonomous sync or sends conflict content to a model. Existing `sync.agentMode` values are accepted but ignored, without rewriting settings. Review changes with **Sync now** or choose a [startup or shutdown action](#startup-and-shutdown). If an older daemon is still running, follow the [cutover guide](./docs/daemon-retirement.md).

<a id="experimental-continuous-sync"></a>

### Continuous sync

**Retired:** Pi Sync ignores existing `sync.continuous` values and no longer watches or polls for recurring transfers. It does not honor retained after-exit grants. Older releases can still act on saved preferences and grants. Follow the [cutover guide](./docs/daemon-retirement.md) before upgrading.

### Merge and partial sync

- Use **Merge settings fields** for independent fields in global `settings.json`, not arbitrary JSON or keybindings. Disabling it does not delete cached sensitive content.
- Configure **Machine-local fields** consistently on every receiving machine. Changing these rules requires a separately confirmed force direction even with `--yes`. Old remote history is **not erased**. Review [settings merge and local fields](./skills/configure-pi-sync/references/configuration.md#settings-field-merge-and-machine-local-fields) for version requirements and migration.
- Before enabling **Content merge / partial progress**, check format compatibility with older clients. A clean text merge is **not a semantic correctness guarantee**. Review divergent session histories manually.
- Use partial sync to advance independent paths while keeping unresolved versions on both sides. Choose **Review unresolved conflicts** (`/sync conflicts`) to review private versions and resolve a whole group. Resolve outstanding groups before ordinary push, pull, or rollback; force a direction only after reviewing the consequences. See [content merge and partial recovery](./docs/content-merge-audit.md).

For status labels and optional [Pi Statusline integration](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-statusline/docs/extension-status-protocol.md), see [Status display](./skills/configure-pi-sync/references/configuration.md#status-display).

### Example settings

This minimal Git setup uses an existing private remote and shows both default actions:

```json
{
  "version": 10,
  "activeSyncSetup": "home",
  "onSwitch": "ask-before-pull",
  "skipSecretScan": false,
  "showStatus": true,
  "storageConnections": {
    "github": {
      "type": "git",
      "remote": "git@github.com:owner/private-pi-sync.git"
    }
  },
  "syncSetups": {
    "home": {
      "storage": {
        "connection": "github",
        "branch": "pi-sync/home",
        "path": "pi-sync/home"
      },
      "sync": {
        "include": ["settings.json", "AGENTS.md"],
        "onStartup": "off",
        "onShutdown": "off"
      }
    }
  }
}
```

### Retired ignore-file policy

**Breaking change:** Pi Sync no longer uses `.syncignore` or a custom rule file. It blocks retired settings, snapshots, and recovery records instead of guessing what to sync. Upgrading does not delete or convert existing settings, rule files, or remote history.

If only the remote snapshot or last accepted sync is blocked, keep your setup and [choose a new, empty storage location](./skills/configure-pi-sync/references/configuration.md#start-at-a-fresh-storage-location). For local settings or pending recovery errors, run `/skill:configure-pi-sync` or follow the [manual recovery guide](./skills/configure-pi-sync/references/configuration.md#retired-ignore-file-policy).

### Legacy path rules

Use **Settings → Excluded paths** for selected paths or **Settings → Agent directory scope** for directory rules. Excluded local files stay in place, even on rollback. New publications omit matching paths, but old history is **not erased**. Removing rules can expose or replace content. See [Excluded paths](./skills/configure-pi-sync/references/configuration.md#excluded-paths) for syntax, compatibility and recovery.

See the [exclude policy safety audit](./docs/exclude-policy-audit.md) for the review checklist and limits of local testing.

### Transfer size limits

In **/sync → Settings**, set **Max file size** or **Max directory size** for the current setup. Enter `Off` or a positive whole number of MiB. Allow for uncompressed sizes, including nested files in each directory, not the entire sync root. Exceeding a limit blocks the transfer rather than skipping files, even with `--force` or `--yes`.

**Before enabling either limit, close or upgrade older Pi processes that use this agent directory.** Enabling a limit requires version 9 or later of the local `pi-sync.json`. Older processes refuse the entire document, even for other setups. Turning both limits Off does not downgrade the file. Remote peers need no upgrade for this setting alone; it does not change snapshots.

If blocked, inspect `/sync diff`, narrow the selection with [path exclusions](#legacy-path-rules), then review a Push or Pull from the side that has the version you want. See [Transfer size limits](./skills/configure-pi-sync/references/configuration.md#transfer-size-limits) for the manual settings fields, an example, and recovery guidance.

### Scan limits

If the agent-directory scan exceeds 64 MiB, open **Settings → Agent directory scope** to exclude large files or folders you do not need to sync. Reopen the transfer review.

Read the [settings reference](./skills/configure-pi-sync/references/configuration.md) for complete S3/R2, Git, and WebDAV examples, backend fields, content policy, legacy paths, and recovery steps.

## 🧠 Skills

Pi can automatically load the [configuration skill](./skills/configure-pi-sync/SKILL.md) when you ask about Pi Sync settings, path selection, or local errors. For example, ask “How do I keep my cache folder off other devices with Pi Sync?” Use `/skill:configure-pi-sync` to load the skill explicitly.

The skill explains settings and uses summarized evidence for troubleshooting. It does not edit settings or run transfers. Use **/sync → Settings** for routine changes and `/sync` for initial setup, masked credential entry, and reviewed operations. See the [settings reference](./skills/configure-pi-sync/references/configuration.md) for non-TUI guidance and recovery.

## 💬 Commands

Use `/sync` in TUI or RPC and `/sync help` for syntax. Print and JSON modes cannot show the required prompts. RPC settings preferences and included-content reviews are read-only.

- For manual setup, start with `/sync init`. Use `/sync use <setup>` to switch setups and `/sync files` to review selection. To inspect another setup without switching, try `/sync diff --setup home`.
- Review `/sync diff` before a two-way `/sync sync` or a directional `/sync push` or `/sync pull`. Use `/sync conflicts` for unresolved groups.
- Find the full ID in `/sync history` before `/sync rollback <snapshot-id>`. Rollback both replaces local content and republishes the historical snapshot.

Push publishes data externally; Pull can replace or delete local files. Use `--yes` (`-y`) only after reviewing the affected content. For divergent changes, choose a direction explicitly: `--force` on `sync` does not choose for you. Review [Settings](#-settings) and [Manager, conflicts, and recovery](#-manager-conflicts-and-recovery) before forcing a direction, skipping confirmation, or removing a lock.

The retired `/sync daemon` command only shows [migration guidance](./docs/daemon-retirement.md); it cannot stop an old process.

### Migrating from the retired check commands

**Breaking change:** `/sync status`, `/sync doctor`, `/sync config`, and the **Check remote status** and **Diagnostics** menu actions are gone. Entering the old commands shows migration advice without contacting storage. Use **/sync → Settings** to review sync setups and storage connections, **View differences** or `/sync diff` to compare files, and the Debug tool below for baseline-relative checks. A read does not verify write access. For a missing WebDAV history entry, open **History** and review **Repair active snapshot history**. No settings conversion is required.

<a id="-tools"></a>

## 🛠️ Tools

With [Debug mode](#debug-mode) enabled in TUI or RPC, Pi's tool allowlist still applies. The model can call `pi_sync_debug` directly or use `tools.pi_sync_debug({ action: "latest" })` in `codemode` on Pi versions that support it. In `codemode.mode: "only"`, use scripts.

- `latest` reads a recent summary from the private log without contacting storage. The result is historical; no record does not mean sync is clean.
- `recheck` reads the current setup's remote storage and returns a summary to the model **without a confirmation prompt**. A legacy snapshot may need to be read to compare its content selection. Leave Debug mode off if you do not want the model to have this access.

The model receives a summary, not raw logs, credentials, paths, or file contents. A read does not verify write access or repair History.

## 🔄 Backend and recovery model

Git requires Git 2.30 or newer and a SHA-1-format remote repository.
Use an SSH or HTTPS remote without embedded credentials.
When editing a Git setup, changing its storage path also requires a new owned branch so the existing branch remains readable at its reviewed path.
The private bare cache under `<agent-dir>/pi-sync/git/` is rebuildable.
If an older version reported a malformed Git tree after publishing a filename containing U+2028 or U+2029, check the existing head with the updated reader before retrying. It can read those names without rewriting the branch.

WebDAV requires HTTPS except loopback tests.
URL credentials, query strings, fragments, unsafe redirects, weak/missing ETags, and ignored conditional headers fail closed.
If a publication activates a snapshot but leaves its History entry missing, open **/sync → History** and choose **Repair active snapshot history** when offered. Confirm the exact setup and snapshot. The repair uses a temporary write/delete probe and adds the missing entry; it does not change the active snapshot or any local files.

For S3/R2, configure the canonical endpoint before syncing; even same-origin redirects are rejected. The server must honor `If-Match` and `If-None-Match: *` and rotate strong ETags. Credentials must allow read, write, and delete under the selected storage path for the publication probe. If cleanup fails, manually remove the reported key under `.pi-sync-probes/`. Bucket versioning may retain probe versions.

Preserve a blocked transaction and its backup, close Pi, and review the private evidence before restoring selected paths. Malformed or unsupported journals are not disposable. Pi may have loaded resources before recovery, so reload or restart explicitly if loaded resources need to match restored files.

Pull and rollback save a backup in `backups/` under the [active state root](#migrate-local-state) before applying changes. See [Restore a local backup](#restore-a-local-backup) for local edits that were never published.

For a selected top-level file, Pull and rollback show the name on disk before deletion. For example, a backup can list `AGENTS.md` while the file to remove is `agents.md`. If both spellings exist, preserve both copies and resolve the ambiguity before retrying.

Use canonical agent and session paths in directories you control. Pi's file queue uses different keys for existing and missing aliases. Old journals recorded under an alias require manual review; changing the agent path alone does not authorize recovery or rewriting those journals.

Pi Sync protects known sessions from registration, not from the time Pi core opens them. Pull skips known active sessions. If Pi Sync cannot verify a registered process or a required write would affect an active session or a session switch, it stops the write. Neither **Force pull…** in the manager nor `/sync pull --force --yes` bypasses these checks.

Pause external writers, especially tools that move or replace directories. The lock coordinates Pi Sync operations, not arbitrary editors or unregistered processes. An editor can change a file or its parent between the final check and replacement. If content or a version changes and then returns to its original value, the checks may miss the intervening change (the ABA problem).

Newer edits or an interrupted replacement can require manual recovery even if installation never ran. Do not assume missing content means a removal is unfinished.

A pending publication record survives a restart. In the manager, choose **Sync…** (**Sync now** in RPC) to check it before reviewing synced content. When that record is present, `/sync sync` checks the remote version and contents against local evidence. It can finish a verified merge but cannot submit a new publication. An older journal with no proof that publication finished can require manual recovery. If Pi Sync verifies a one-way transfer such as Push, run `/sync sync` again to review any remaining changes. If the result is uncertain, Pi Sync keeps the record and blocks new publication. Seeing the old remote version once does not rule out a late write. Preserve the evidence and review `/sync diff`; do not force a direction or downgrade to bypass recovery.

Removing a local setup or connection never deletes remote data.

### Recover excluded files from History

History rollback follows the current sync rules and does not restore excluded files. If the file exists in a local backup, [extract it from that backup](#restore-a-local-backup). Otherwise, keep the snapshot reference from Push and the original storage location. This release has no single-file extraction command for remote History. The [legacy extraction example](https://github.com/narumiruna/pi-extensions/blob/8b38fefa8a5f9afb5a8d1125935dd691f7055584/packages/pi-sync/README.md#recover-excluded-files-from-history) requires the old library and a separate private agent directory. Do not run old tooling against the active agent directory or restart an old daemon to extract a file.

### Restore a local backup

Use the exact backup path reported by Pull. Close all Pi processes using the affected agent directory. The backup is private and can contain unpushed settings and sessions. Extract the file you want to restore into a private temporary directory before replacing any local file. This example verifies the file's stored checksum and does not contact remote storage:

```sh
backup='/path/reported/by/pull.json.gz'
relative='settings.json'
scratch=$(mktemp -d)
node --input-type=commonjs - "$backup" "$relative" "$scratch/restored" <<'JS'
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { gunzipSync } = require('node:zlib');
const [archive, relative, output] = process.argv.slice(2);
const snapshot = JSON.parse(gunzipSync(readFileSync(archive), { maxOutputLength: 512 * 1024 * 1024 }));
const entries = snapshot.files.filter((file) => file.path === relative);
if (entries.length !== 1) throw new Error('Expected exactly one matching backup path.');
const bytes = Buffer.from(entries[0].contentBase64, 'base64');
if (createHash('sha256').update(bytes).digest('hex') !== entries[0].sha256) throw new Error('Backup checksum mismatch.');
writeFileSync(output, bytes, { flag: 'wx', mode: 0o600 });
JS
printf '%s\n' "$scratch/restored"
```

Compare the extracted file with the current version. Keep any newer changes you need, then copy the verified file back to its original path. For a logical `sessions/` path, use the session directory from before Pull, not necessarily `<agent-dir>/sessions/`. Do not copy over a symlink, publish a local backup, or extract it wholesale over the agent directory. Remove the temporary copy after verifying your restored file.

### Migrate local state

New installations use `<agent-dir>/pi-sync/`. If you still use `<agent-dir>/.pisync/`, close every other Pi process, especially older versions that do not understand the migration guard. Run `/sync migrate-state` and confirm the review (or pass `--yes` for an already reviewed RPC workflow). If a legacy lock or guard is active, wait for it to clear.

If both roots exist or either root is a symlink or non-directory, do not merge or delete data.
Preserve both roots before manual recovery; with every Pi process closed and no destination conflict, rollback is an atomic rename from `pi-sync/` back to `.pisync/`.

## 🔒 Security and privacy

Agent-directory sync excludes Pi login credentials, project trust, and Pi Sync state. It can still include private files that secret scanning cannot identify. Adding `sessions` can upload prompts, tool output, paths, images, and secrets. Review the content and use a trusted destination.

Enable **Settings → Skip secret scan** only after reviewing the destination and selected content because it disables push scanning for **every setup**. See [Secret scanning](./skills/configure-pi-sync/references/configuration.md#secret-scanning).

Cancellation is not an undo operation. If publication or apply may already have started, check the outcome and preserve any recovery evidence before retrying.

## ♿ Terminal accessibility

Pi exposes terminal components rather than a semantic or ARIA tree.
Color is supplementary. Use `/sync` for keyboard access to review actions.

## 🔎 Keywords

Pi extension, Pi coding agent, settings sync, Git, WebDAV, Nextcloud, Cloudflare R2, S3-compatible storage, storage connections, sync setups, snapshot sync, dotfiles sync.

## 📄 License

[MIT](./LICENSE)
