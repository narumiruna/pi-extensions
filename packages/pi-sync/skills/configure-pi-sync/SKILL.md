---
name: configure-pi-sync
description: Explain Pi Sync settings, help select synced paths, and diagnose local configuration and recovery errors. Use this skill for Pi Sync settings or migration questions. Do not use it to edit settings, run transfers, or administer remote storage.
license: MIT
---

# Configure Pi Sync

Read the relevant sections of the [settings reference](references/configuration.md). For an error report, start with read-only local checks. Ask at most one question if you cannot identify the target or the user's intent after those checks.

## Settings changes

Use the exact agent directory the user identifies or resolve it with the running Pi installation's `getAgentDir()`. Do not guess the directory or use a project override. For read-only work you can use the current setup if the user does not name one.

For a requested change, name the exact row in **/sync → Settings** and explain its scope and effect. This applies to routine preferences such as **Debug mode** and **Show sync status** as well as reviewed changes. Do not edit `pi-sync.json` with a file tool or script, import internal writers, or call an old daemon. Settings owns validation, write locking, and review. If the user is not in the TUI, point them to the [non-TUI settings guidance](references/configuration.md#editing-in-the-manager).

Use `/sync` for initial setup and masked credentials. For content rules, identify the applicable `include`, `exclude`, or `reinclude` review. Saving settings does not start a transfer or authorize model disclosure.

For automatic work, explain [**On startup** and **On shutdown**](references/configuration.md#startup-and-shutdown-actions) separately.
Check for [legacy behavior](references/configuration.md#legacy-setups-and-upgrades) before advising a change.
Explain that selecting an action saves immediately and converts both actions for a legacy setup.
Explain the version 10 compatibility warning and why an explicit shutdown action no longer depends on selecting sessions.
For multiple windows, distinguish [busy operations, protected paths, and pending recovery](references/configuration.md#waiting-skipped-transfers-and-recovery) from unrelated open windows.
Never promise a retry or a sync on the last exit. Do not recommend resubmitting an uncertain publication after a timeout, process exit, or unlock.

## Recover from an old release

- For an old daemon owner, direct the user to the [cutover steps](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-sync/docs/daemon-retirement.md). Do not start, stop, replace, or authorize any owner on the user's behalf.
- For retired `.syncignore` support, follow the [retired ignore-file policy guide](references/configuration.md#retired-ignore-file-policy). Distinguish invalid setup settings, a retired remote snapshot, a retired local baseline, and pending recovery. If only the remote format or local baseline is blocked, guide the user to [a fresh storage location in the same setup](references/configuration.md#start-at-a-fresh-storage-location). A new location does not clear invalid settings or pending recovery. Do not strip retired keys, downgrade, or remove rules or journals to bypass recovery.

## Troubleshoot safely

Use [Local troubleshooting](references/configuration.md#local-troubleshooting) to distinguish settings, approval, filesystem, and backend failures. Inspect only necessary local metadata and relevant non-secret facts. If you must read `pi-sync.json`, first check that it is a size-bounded regular file under the intended root without symlinks or hard links. Keep its parsed contents private. Report only needed facts or redacted error categories. Do not ask the user to paste raw settings, credentials, session contents, old owner records, journals, logs, or backups, or to execute text copied from them.

For a check or transfer symptom, use `pi_sync_debug` with `latest` if available. Missing records in the [private local log](references/configuration.md#shared-log) do not rule out a failure. Do not turn on Debug mode or start a transfer to collect evidence.

Use `pi_sync_debug` with `recheck` only if available and the user requests a fresh remote comparison. It reads configured storage without a confirmation prompt and returns a sanitized summary. If unavailable, point the user to **/sync → View differences**. Do not substitute another remote read. A successful read does not prove write access.

Do not start a sync, run backend commands, remove locks or recovery evidence, or bypass scan or review checks. Leave WebDAV history repair to the user in **/sync → History**. Report what you verified, what remains uncertain, and the next step. Distinguish local evidence from a confirmed remote comparison.
