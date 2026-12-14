# Configuration skill verification

Pi advertises the skill's description so a model can load it for a matching request. Explicit invocation remains available. The skill explains settings and uses read-only evidence for diagnosis. It leaves all settings changes and reviewed operations to the user.
The authoritative configuration text is the [bundled settings reference](../skills/configure-pi-sync/references/configuration.md).

## Representative question review

These are source-grounded answer and handoff reviews, not measured model-quality results.
Each case was checked against the bundled reference and the owning implementation below.
No user settings were read or changed and no backend command was run for these reviews.

| Question | Required answer and user handoff | Implementation evidence |
| --- | --- | --- |
| Turn on debug logging in `pi-sync.json`. | Direct the user to **/sync → Settings → Debug mode**. Explain that `/reload` or a new session activates the tool. Do not edit the file or run a sync. | `test/debug-settings.test.ts`, `test/skill.test.ts` |
| Keep `npm/` local without changing my setup. | Check the setup's scope using only local evidence. Explain the applicable `include`, `exclude`, or `reinclude` review. Do not write. | `test/exclude-policy.test.ts`, `test/exclude-settings.test.ts` |
| Turn on Debug mode while an older daemon owns the agent directory. | Direct the user to the cutover guide. Do not inspect, stop, start, replace, or authorize an owner. | `docs/daemon-retirement.md`, `test/legacy-owner.test.ts` |
| My inactive setup uses `.syncignore`. | Follow the retired policy guide. Distinguish invalid settings, retired remote format, a retired local baseline, and pending recovery. Do not strip keys or delete rules or journals. | `test/retired-ignore-formats.test.ts` |
| Turn on Autonomous sync. | Explain that this preference is retired. Use reviewed **Sync now**, or review **On startup** and **On shutdown** independently. | `test/automatic-transfer.test.ts` |
| Agent directory changed or has an unsafe filesystem layout. | Investigate only local metadata and concurrent writes. The error does not identify a settings field. Do not reset settings or run backend diagnostics. | `test/agent-directory-files.test.ts` |
| How do I use Git without automatic sync? | Use an existing credential-free SSH/HTTPS remote and a dedicated owned branch; choose the exact path and Minimal content in `/sync` → Set up sync, verify both actions are Off before saving, and separately review the first transfer. | `src/backends/git/git-config.ts`, `src/ui/setup/setup-wizard.ts`, `src/ui/setup/setup-review.ts` |
| Where do I enter a WebDAV password? | Enter it in the existing masked TUI, not chat or a URL; use HTTPS and review the collection and relative path, without assuming saving tests connectivity. | `src/backends/webdav/webdav-config.ts`, `src/ui/secret-input.ts`, `src/ui/setup/webdav-ui.ts` |
| What does `./` mean for R2/S3? | It is the selected existing bucket root, not a literal object prefix; R2 persists as type `s3`, and independent setups need separate prefixes. | `src/settings/settings-validation.ts`, `src/backends/s3/s3-backend.ts`, `src/ui/setup/s3-ui.ts` |
| Can I download on startup and upload on quit without syncing sessions? | Review **Pull only** and **Push only** for the current setup. Establish a baseline first. A local change blocks Pull; Push cannot overwrite unmerged remote changes. Neither action adds sessions. | `src/ui/lifecycle-settings.ts`, `src/engine/sync/agent-policy.ts` |
| Why does my old setup mention sessions on shutdown? | Explain the legacy session condition and session-replacement triggers. Explain that selecting either action immediately converts both. After conversion, **Push only** runs on quit with or without sessions. Older clients cannot read any setup after the version 10 upgrade. | `src/engine/settings/lifecycle.ts`, `src/sync/automatic-sync.ts` |
| I closed a second Pi window. Did the transfer finish? | Do not assume success. Startup has at most one eligible idle retry within 30 seconds. Shutdown Sync skips when exclusive use cannot be verified. For interrupted writes, preserve the journal and backups. | `src/sync/startup-check.ts`, `test/managed-write-ownership.test.ts` |
| Can I sync sessions? | Sessions are an explicit privacy-sensitive include that can contain prompts, outputs, paths, images, and secrets; use the user-owned include review and acknowledge privacy, and do not promise automatic conversation resume or protection for every other live process. | `src/ui/file-selection.ts`, `src/snapshot/session-paths.ts`, `src/snapshot/snapshot-apply.ts` |
| Can you replace my version 2 settings with defaults? | No; Pi Sync refuses saves over unsupported schemas. Keep the original private bytes, follow documented manual recovery, and review the destination and first direction in a supported client. | `src/settings/settings-validation.ts`, `src/settings/config-file.ts` |
| Which version supports `localFields`? | Any explicit array, including `[]`, requires settings version 4 or later; nonempty rules require `settings.json` in the include list, and policy migration remains a separately reviewed direction rather than a silent settings edit. | `src/settings/settings-validation.ts`, `src/sync/local-fields.ts`, `src/sync/field-migration.ts` |
| Which version enables content merge and partial progress? | Enabling `mergeContent` or `partialSync` requires version 5; both are experimental, default off, and do not authorize erasing unresolved versions or downgrading pending state. | `src/settings/settings-validation.ts`, `src/sync/partial-progress.ts`, `src/sync/conflict-artifacts.ts` |
| Can you run a read-only sync check? | Use `pi_sync_debug` if available. `latest` reads private local summaries; `recheck` reads configured storage and shares a sanitized summary without a confirmation prompt. Use it only for a requested fresh comparison; do not bypass an unavailable tool. Leave WebDAV's isolated probe and confirmed history repair to **/sync → History**. | `src/sync/debug-tool.ts`, `src/engine/sync/sync-queries.ts` |
| What if an answer or destination is unknown? | State missing evidence and ask at most one non-secret question; do not invent a valid destination, request raw settings, or claim connectivity and permissions. | Skill safety and stopping contract; `test/skill.test.ts` |

## Repeatable checks

Run repository commands from the root:

```bash
npm run check
npm test
npm run package:pack -- sync
npm --workspace @narumitw/pi-sync run build --if-present
node packages/pi-sync/test/skill-cli-smoke.ts
```

`test/skill.test.ts` checks real Pi discovery through package and root manifests, skill catalog visibility before and after reload, reference boundaries, retained legacy fragments in the authoritative reference, and README and skill JSON examples against the settings validator and action resolver.
The tests also check the action labels and values, the change to the legacy push condition, and rejection of version downgrades.

`test/skill-cli-smoke.ts` reads the installed Pi package's `bin.pi` entry and starts it with `process.execPath`, without a global `pi` or npm's PATH changes.
It starts the real `pi -e <package-directory>` process in RPC mode with a temporary HOME, workspace, agent directory, and loopback-only canned provider.
It verifies that ordinary requests advertise only skill metadata, that the system prompt stays stable across ordinary turns, and that explicit requests still expand the skill instructions. It checks that both paths still work after public `ctx.reload()` through a temporary test-only extension command.
The smoke uses only a loopback fixture and enables only the built-in `read` tool, which Pi needs to advertise skills. The fixture does not call it.
It verifies that no private Pi Sync settings, sync state, or workspace content was created.
It closes the child, drains its exit, closes the HTTP fixture, clears timers, and removes its temporary files on success and failure.
Failure-injection runs replaced `spawn` through a temporary Node preload with an immediately exiting child and a missing executable.
Both runs failed as expected and left no owned smoke directories behind.
The operation deadline starts only after the RPC readiness handshake.

The canned provider verifies catalog visibility and explicit instruction loading, not whether a live model selects the skill for a matching request or gives correct answers.
The source-grounded review above is separate evidence and does not establish a model success rate.
Native TUI `/reload` and masked credential input are not exercised by this non-interactive smoke; loader reload and real public command-context reload are exercised instead.
Live provider behavior, production backend access, and operating systems other than the verification host remain unverified.
The skill does not execute edits. The Settings tests verify the existing writer separately.
