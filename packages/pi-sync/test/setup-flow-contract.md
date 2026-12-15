# Setup interaction contract

This matrix describes local settings effects, not proof of remote access. Tests use isolated agent directories and mocked storage. Native Pi inputs distinguish an undefined cancellation from an explicit blank submission; native input placeholders are not displayed. Setup reviews use the adaptive Kit review available in the declared Kit dependency floor (verified against installed `packages/pi-sync/node_modules/@narumitw/pi-tui-kit`).

| Flow | Inputs and defaults | Save and cancellation boundary | Recovery |
| --- | --- | --- | --- |
| Initial Git | Name (`default`), existing remote (required), branch (`main`), directory (`./`), content preset, sessions off first. | Review full remote, whole-branch ownership, branch, directory, every included path and both actions; one atomic connection/setup save. | Invalid remote/branch/path retries that field; Cancel saves nothing. |
| Initial WebDAV | Name, full HTTPS collection URL, username, masked password, path (`./`), content, sessions off first. | Review complete collection and path; one atomic connection/setup save. | Literal angle brackets in accepted WebDAV names/usernames/paths retain existing semantics; no password display. |
| Initial R2/S3 | Name, endpoint, region (R2 `auto`, generic `us-east-1`), explicitly entered existing bucket, path (`./`), masked credentials, content, sessions off first. | No hidden bucket default, no bucket creation. Review endpoint, region, bucket, exact path, all content and both actions. | Placeholder endpoints warn and retry; provider-specific bucket errors do not imply bucket creation. |
| Add connection | Valid unique label and backend address/authentication. | Separate atomic save after its own review; no network access. A saved nested connection survives cancellation of Add setup. | Invalid inputs retry in place; no rollback of an independently saved connection. |
| Add setup | Unique label, existing/new connection, backend coordinates, content, sessions off first. | Existing connection is reread and compared under the settings lock at save; current setup does not change. | Occupied paths retry before content/review; Git requires a different branch even with a different directory. |
| Edit connection | Current address/authentication defaults, affected setup names. | Exact old/new coordinates reviewed; all affected setups use the updated connection for future access. No history is moved. | Connection contents and dependent setup list are checked again under the settings lock. |
| Edit storage location | Existing bucket/branch/path defaults, same connection. | Review exact destination; no rebind, automatic/content changes, or remote migration. | Changed connection or storage coordinates invalidate the review. Changing a Git directory requires another branch. |
| Switch setup | Explicit target and existing on-switch policy. | Existing switch confirmation and optional pull semantics remain unchanged. | Stale preview is rejected; cancellation does not silently switch. |
| Remove | Setup or unused connection, local-only confirmation. | Current setup with siblings must first be switched; an in-use connection cannot be removed. Remote history is never deleted. | Remove dependent setups first; the UI does not offer a nonexistent rebind operation. |

Creating a setup or joining an existing remote sets **On startup** and **On shutdown** to **Off**. The save review shows both actions and the whole-file version 10 compatibility warning. Older setups retain their existing behavior. After setup, select a [startup or shutdown action](../docs/tui-contract.md#startup-and-shutdown-settings) in **Settings** to save it immediately.

Global secret-scan and on-switch settings remain global. Only a legacy shutdown push depends on session selection. Explicit shutdown actions apply to all selected content on quit.

Required blank fields, invalid names, duplicates, control characters, unsafe paths, invalid URLs/branches, and unreplaced placeholders retry the current field. Earlier answers remain in the draft. Escape cancels that input/draft. Masked input retains the field after an empty submission and consumes split bracketed paste before submission shortcuts.

Recoverable local I/O errors retain the exact review and require another explicit Save. Invalid settings files and stale reviews close the old review and require reopening current settings; they are never silently rebased or replaced with defaults. Cancellation cannot undo a write that already passed the atomic publication boundary.

The review component uses Kit's theme, effective bindings, hard Ctrl+C cancel, non-selectable text viewport and adaptive height. A nested review cancellation returns to its owning menu; session replacement/shutdown aborts the entire owning flow. Native input layout/edit semantics are intentionally retained rather than replaced with another wizard framework.

## Diagnostic outcome contract

The S3 diagnostic reads the selected setup's latest pointer. It never lists buckets or performs PUT/DELETE. HTTP success proves only that this GET succeeded, not snapshot validity or write access. An explicit `NoSuchKey` means no snapshot at the requested path; `NoSuchBucket` reports a missing bucket. Other 404 responses remain ambiguous. HTTP 401/403 points to credentials/permissions; timeout and transport failure point to address/network checks. Provider response bodies and credential values are not printed by this probe.

Git explicitly reports that remote write access is untested. The WebDAV write/cleanup probe and repair of a missing active-snapshot history entry are tested only against disposable mock storage.

## Evidence owners

Tests capture custom callback observations and assert after completion where menu error handling could swallow assertions. Root checks and tests remain required; this contract is not a substitute for their results.

A controlled package-directory smoke ran `pi --mode rpc --no-session --no-extensions --no-skills --no-prompt-templates -e ./packages/pi-sync` after building. With temporary HOME/agent settings and a `get_commands` readiness handshake, the real Pi/Jiti process opened seven manager/connection frames, preserved the exact Git remote, cancelled back through the menus, made zero provider requests and left settings byte-for-byte unchanged. Live provider credentials and production remotes are intentionally not exercised.
