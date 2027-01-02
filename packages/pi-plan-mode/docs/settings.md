# Pi Plan Mode settings reference

[Back to README](../README.md)

- [Plan pane](#plan-pane)
- [Default Plan policy tools](#default-plan-policy-tools)
- [Enable inactive built-in search tools in Pi](#enable-inactive-built-in-search-tools-in-pi)
- [Plan reinjection](#plan-reinjection)
- [Fresh implementation runtime](#fresh-implementation-runtime)
- [Export destination](#export-destination)
- [Toggle shortcut](#toggle-shortcut)
- [Interaction shortcut](#interaction-shortcut)
- [Remember interaction mode](#remember-interaction-mode)
- [Safe shell subcommands](#safe-shell-subcommands)
- [Thinking level and persistence](#thinking-level)

## ⚙️ Settings

Run `/plan settings` or open **Settings** from an inactive `/plan` menu to edit **Plan thinking**, **Plan policy tools**, **Plan reinjection**, **Fresh model**, **Fresh thinking**, **Export destination**, **Plan mode shortcut**, **Interaction shortcut**, and **Remember interaction mode**. In the terminal UI, this screen also includes **Plan pane**.
You can also edit `$PI_CODING_AGENT_DIR/pi-plan-mode.json` (normally `~/.pi/agent/pi-plan-mode.json`) manually.
`safeSubcommands` is JSON-only.
Plan mode reads the optional file at session start and watches it for changes.
The entry/exit shortcut is disabled when `toggleShortcut` is omitted. The interaction shortcut defaults to Ctrl+Shift+S.
```json
{
  "thinkingLevel": "inherit",
  "defaultPlanTools": ["read", "bash", "grep", "find", "ls"],
  "implementationPlanRetention": "clear-on-start",
  "defaultImplementationModel": {
    "provider": "anthropic",
    "modelId": "claude-sonnet-4-5"
  },
  "defaultImplementationThinkingLevel": "high",
  "defaultPlanExportPath": "PLAN.md",
  "safeSubcommands": {
    "git": ["rev-parse", "blame"],
    "gh": ["pr view", "issue list"],
    "kubectl": ["get", "apply"],
    "npm": ["run inspect-custom"]
  },
  "toggleShortcut": "<your_key>",
  "interactionShortcut": "ctrl+shift+s",
  "rememberInteractionMode": true,
  "planPane": "right"
}
```

### Plan pane

`planPane` accepts `right` (default), `left`, `floating`, or `off`. Saves from **Plan pane** take effect immediately, including during an active Plan workflow. Valid edits to the watched user file also take effect; an invalid update does not replace the active settings.

The pane opens without taking keyboard focus when a managed draft or completed plan has content. Missing, blank, or unreadable drafts do not open a pane. Existing tool errors still appear in the conversation. Read-only workflows only show completed plans. The pane closes when you end Plan mode, save the plan for later, or start implementation. RPC, print, and JSON modes do not display a pane.

Press **F4** from the main editor to hide or reopen the pane. Hiding lasts across draft edits, completion, resizing, and placement changes. It resets when you start a new workflow, switch sessions or branches, or run `/reload`. Reopening starts at the top. The shortcut never overrides `off` or writes settings. If F4 already has an effective Pi binding or is the loaded **Plan mode shortcut**, Plan mode does not register it. See `/hotkeys` for registered shortcuts. A custom editor must forward Pi extension shortcuts to support F4.

When the plan overflows, a scrollbar appears on the right and a range such as `1–10 / 23` appears at the bottom right. The range counts displayed Markdown rows, including blank rows, after wrapping. It excludes the pane title and borders. Resizing can change the total. Both indicators disappear when the whole plan fits.

#### Split pane (`right` or `left`)

The split pane needs a compatible Pi fullscreen layout at least 80 columns wide and 12 rows high. By default, the plan uses 45% of the width left after reserving one column for the divider. At 120 columns, the conversation gets 65 columns and the plan gets 54. The pane keeps at least 24 columns and the conversation at least 48. Drag the divider with the left mouse button and release it to save the new width without taking keyboard focus.

The split pane uses Pi's existing renderer. If a plan becomes available or you move its pane while a native BTW split is open, the pane waits until you close BTW. Removing the pane keeps it closed. **F4** does not queue a request to reopen a hidden pane. Press **F4** again from the main editor after you close BTW.

Use the mouse wheel inside the pane to scroll the plan without scrolling the conversation. The range occupies a separate bottom row. Older Pi versions without the required layout controls retain the original split pane without the range.

When Pi updates a draft, the split pane tries to keep the first visible paragraph in place. For repeated text it checks the Markdown headings and nearby paragraphs. For example, it distinguishes **First → Steps** from **Second → Steps**. If the document title changes, it can still follow the paragraph when the remaining heading path is unique in both drafts and the nearby text matches.

If the pane cannot identify the paragraph, it tries the nearest preceding heading it can identify, then the nearest valid row to the old position. If you have not scrolled, the pane stays at the top. Opening a completed plan or reopening the pane starts at the top.

The optional `planPaneWidthRatio` stores a number greater than `0` and less than `1`, shared across both sides, projects, sessions, and restarts that use the same Pi agent directory. Set it to `0.5` for an equal split or remove it to restore the default of `0.45`. Existing values take precedence over the default. Valid edits to the watched file apply without restarting Pi. A failed drag save restores the last confirmed width. Terminal resizing does not change the saved width.

#### Floating preview (`floating`)

The floating preview works in regular and fullscreen TUI. It starts near the top right and needs at least 28 columns and 10 rows. Its bounds leave four bottom screen rows clear, but it can overlap an editor that extends into the preview area. Focus stays in the main editor unless you explicitly enter adjustment. The preview waits while a Plan questionnaire is open. On Pi versions without the required overlay controls, Plan Mode shows a warning instead of an empty preview. Update Pi or choose a different layout.

The range appears in the bottom border. The scrollbar indicates position only.

- In fullscreen, drag the title to move the preview or its lower-right grip to resize it. Scroll inside the preview with the mouse wheel. These actions do not take keyboard focus.
- In either renderer, press the displayed **F10**, **F11**, or **F12** shortcut from the main editor to enter adjustment. Arrow keys move, **Shift+arrow** keys resize, and **Page Up** and **Page Down** scroll. **Escape**, **Ctrl+C**, or Pi's configured interrupt key returns to the main editor without ending Plan mode.
- Adjustment uses the first of F10–F12 not assigned to an effective Pi binding in that mode or to the loaded **Plan mode shortcut**. Fullscreen search runs before preview keys. A search remap can take priority over those keys; if it uses Ctrl+C, adjustment is unavailable in fullscreen. Other extensions may also handle input before Plan mode.

Press **F4** to close the floating preview, including during adjustment. Reopen it to reuse its last position and size for the current workflow. Geometry never uses `planPaneWidthRatio` and is not saved to disk. If Pi refuses to change renderer while an overlay is open, hide the preview before switching modes.

### Plan helper tools

Plan helper schemas are stable from extension registration onward, and Plan mode does not call `setActiveTools()`.
Tool visibility alone is not Plan activation.
Only the latest effective active Plan contract authorizes `plan_mode_question` or `plan_mode_complete`; ordinary planning and the `writing-plans` skill use their own workflow instead.
The retired `toolVisibility` key is ignored and preserved as unknown data when another setting is saved or a legacy settings file is migrated.

### Default Plan policy tools

`defaultPlanTools` defines the initial runtime allowlist when a session has no stored pre-start selection.
Omit it—or choose **Use automatic safe built-ins**—to allow already-active safe built-ins by default.
An explicit empty array appears as **No optional tools** and denies every ordinary tool while the required helpers remain callable in Plan mode.
Neither setting changes model-visible tool schemas.

Tool names must be non-empty strings; duplicates are removed in first-seen order.
Explicit configured or session-selected names remain policy intent when their tool is unknown or inactive, but Plan mode never registers or activates them.
The inactive menu takes a fresh registered and active tool snapshot each time it opens, while an already open picker does not update in place.
At the workflow's first provider-bound context, after every `before_agent_start` handler has settled, Plan mode resolves retained names against Pi's live registry, exposure, and active declarations and freezes the executable allowlist.
Automatic defaults recheck the effective source metadata at that boundary, so a custom override of a safe built-in name still requires explicit opt-in.
The resolved allowlist persists with the active workflow and restores without reopening the resolution boundary after reload, resume, or tree navigation.
Names unavailable at resolution wait for the next Plan workflow rather than a new session.
An admitted tool may be reactivated or declared later without widening that frozen policy, but current hidden exposure still blocks it.
Settings shows unresolved names as pending registration; resetting to automatic removes the entire override.

Direct and `model-only` tools must be active; registered `codemode` or `deferred` tools can be selected without direct activation.
MCP `codemode-deferred` is represented as public exposure `deferred`.
`model-only` tools cannot run as nested calls; hidden and unsupported exposure remain unavailable regardless of active declarations or saved names.
Missing exposure on older Pi versions retains the direct-tool behavior.
Native MCP tools and orchestration tools require explicit opt-in just like other tools outside the reviewed core policy; server annotations never grant permission.
For example, `"defaultPlanTools": ["read", "codemode", "mcp__docs__read"]` permits that MCP tool through an already-active `codemode` orchestrator.
Selecting either tool does not enable the other, and every nested call needs its own Plan-policy admission.
Pi's `tool_search` can declare a tool without restarting an admitted workflow, but cannot add an unselected name to its frozen Plan policy.

Allowing a custom tool trusts its effective implementation; Plan mode does not infer its side effects from arguments or annotations.
Pi resolves tools by name, so if an extension overrides a built-in name, the effective extension tool is selected instead.
The explicit tool list cannot enable `edit`, `write`, or `update_plan`. `bash` and `powershell` stay subject to their limited-shell policy, including nested calls and regardless of source metadata.

A selection accepted through **Choose tools, then start…** or `/plan tools` is stored in that Pi session and takes precedence over `defaultPlanTools` when the session resumes.
The global setting remains the policy baseline for fresh sessions and sessions without an explicit selection.
Settings saves immediately, but saved policy names and thinking apply only when a later Plan workflow starts; they never mutate active schemas or a workflow already in progress.

### Enable inactive built-in search tools in Pi

Pi's default selection leaves the registered built-ins `grep`, `find`, and `ls` inactive.
Settings and `/plan tools` label these rows **inactive in Pi**, not **blocked by Plan policy**.
Pi controls tool activation; `defaultPlanTools` only grants Plan-mode execution permission and never activates tools.
Built-in `edit` and `write` are not selectable. Only eligible automatic workflows can use them for the [managed draft](./command-workflows.md#managed-markdown-drafts).

Change the Pi settings used by the current session, **not** `pi-plan-mode.json`.
For the CLI, the user file is normally `~/.pi/agent/settings.json`, or `$PI_CODING_AGENT_DIR/settings.json` when configured.
SDK hosts can use a different `agentDir` or a custom or in-memory `SettingsManager`; ask the host which settings source and restart procedure apply rather than assuming the CLI path.
The picker cannot determine that source and does not display a concrete Pi settings path.

**Full selection (including Pi releases before 0.99 with `defaultTools`):** plain names replace the defaults.
If you use Pi's normal defaults, this full list preserves them and adds the search tools:

```json
{
  "defaultTools": ["read", "bash", "edit", "write", "grep", "find", "ls"]
}
```

If you already have a plain-name `defaultTools` list, add `"grep"`, `"find"`, and `"ls"` to it instead of replacing your custom selection with this example.

**Additive selection (Pi 0.99 or newer only):** `+name` and `-name` modifiers change the inherited selection.
With no existing `defaultTools`, use:

```json
{
  "defaultTools": ["+grep", "+find", "+ls"]
}
```

On Pi 0.99+, append these modifiers to an existing non-empty `defaultTools` array to preserve custom inclusions and exclusions.
If your existing list is `[]`, use plain names `["grep", "find", "ls"]` to enable only the search tools; a modifier-only list would restore the inherited defaults too.
Do not use modifiers on older releases: they treat them as exact names and can disable the normal built-in tools.
Preserve unrelated settings in either setup.
Releases without `defaultTools` need an upgrade for this setup; the extension's older-Pi compatibility is unchanged.
Restart Pi, then reopen `/plan settings` → **Plan policy tools** or `/plan tools` and select the tools if your Plan policy does not already allow them.
CLI tool allowlists/exclusions can override this setting, and trusted project settings can affect the effective selection.
If the rows remain inactive, check those overrides before changing Plan policy.
Custom tools and overrides of built-in names still require explicit Plan-policy opt-in; this setup does not bypass blocked policy, hidden exposure, or missing registration.

### Plan reinjection

The stable JSON field `implementationPlanRetention` controls whether and how long the `context` hook restores the exact approved plan when ordinary model context no longer contains it.
Omit it or use `clear-on-start` for **Off — conversation history only**, the default Codex-like behavior with no active-plan state or hidden context injection.
In the planning session, this policy sends `Implement the plan.` and relies on the accepted plan already present in ordinary conversation history.
A fresh session or saved-plan implementation instead places the complete plan in one ordinary kickoff prompt because its planning history is unavailable or intentionally excluded.
Use `clear-after-first-run` for **Through first implementation run** to guarantee the exact plan until that implementation's first fully settled run ends.
Use `keep` for **Until manually cleared** to guarantee and reinject the exact plan until `/plan exit` or supersession.
A resumed guaranteed-plan cleanup policy re-arms against the first context in the replacement session.
Failed handoff delivery restores the ready or saved plan and does not run automatic cleanup.

Changing this setting applies to the next Implement action only.
Each guaranteed-plan implementation stores its effective policy, so a later Settings save cannot shorten or extend an implementation already in progress.
Conversation-history-only implementation has no active Plan-mode state to show, export, or clear after kickoff.

### Fresh implementation runtime

Omit `defaultImplementationModel` and `defaultImplementationThinkingLevel` to use **same as plan**, the default.
A configured model is an object with non-empty `provider` and `modelId` strings of at most 512 characters each.
`defaultImplementationThinkingLevel` accepts `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`; use omission rather than `inherit` for **same as plan**.
Choosing **Same as plan** in Settings removes the corresponding field.

The model picker snapshots the current session's scoped models when a non-empty scope exists, otherwise Pi's currently available models.
A configured model outside that catalogue remains stored but is ineffective for that handoff: Settings and the ready-plan fresh screen report that it is unavailable and fall back to the planning session model.
The preference becomes effective again if the model returns to the applicable catalogue.
This fallback also protects a persistent default that disappears while the ready-plan fresh screen is open.
Authentication and one-shot model races still use the normal fresh-handoff preflight and recovery behavior.

These persistent values seed each ready-plan **Start fresh and implement** screen, where either choice can be overridden once without changing Settings.
The saved-plan direct fresh action applies the persistent values without an extra picker and warns when its configured model falls back.
Changes save immediately and apply to later fresh implementation actions; an already open fresh-action screen keeps its own menu-local draft.
They never switch the planning session's current model or thinking level.

### Export destination

`defaultPlanExportPath` controls only exports that omit a path.
Omit it—or submit an empty value in Settings—to use `PLAN.md`.
The value must be a non-empty string of at most 4,096 characters without terminal control characters or NUL.
Relative values are resolved against the current working directory at export time; the Settings detail and every export input preview the concrete resolved destination.
An explicit `/plan export <path>` is a one-off override and does not edit Settings.
Saving a new destination affects the next export immediately, including export of a currently active implementation.

The existing no-overwrite, cancellation, and atomic Plan-state behavior is unchanged.
A failed save rolls the row back to its previous value; a failed or cancelled export preserves the plan and target.
Long previews wrap or truncate to the available terminal width without changing the raw path used by the action.

### Toggle shortcut

`toggleShortcut` configures the Plan-mode toggle in TUI mode; it is disabled by default.
Set it to a Pi key identifier, or omit it to disable the shortcut on the next load.
Enabling, changing, or removing the shortcut requires `/reload` or restarting Pi, whether saved through Settings or edited in JSON.
The current binding stays unchanged until then; Settings shows the configured value separately from the value loaded at startup.
Pi snapshots shortcut registrations when binding the editor, so Plan mode registers once per extension runtime rather than attempting live rebinding.
Other settings retain their existing watched reload behavior, and `/plan` commands are unchanged.

Avoid conflicts with Pi or other extension shortcuts; the startup value is a registration preference, not a guarantee that Pi accepts it or the terminal sends that key combination.
Tree navigation and compaction do not apply pending shortcut changes.
Bracketed paste does not trigger the mode toggle, interaction shortcut, or pane controls, even if a marker spans input chunks. After the end marker, the next key works normally. A standalone Escape still exits pane adjustment.

### Interaction shortcut

`interactionShortcut` switches between questionnaires and free discussion in TUI. The default is Ctrl+Shift+S.
Enter a single Pi key identifier: an unmodified function key or a key with Ctrl, Alt, or Super.
Submit a blank value in Settings or remove `interactionShortcut` from JSON to restore the default.
Save the change, then run `/reload` or restart Pi. Settings shows the saved value separately from the startup binding. RPC can save the value but does not run the shortcut.

Plan mode does not register this shortcut if it conflicts with a native Pi binding, the loaded Plan mode shortcut, Ctrl+C, or the Plan pane keys (F4 and F10–F12).
At startup, Plan mode does not assume a keyboard layout maps Shift plus an ASCII letter to punctuation. A custom layout, terminal interception, or a shortcut from another extension can still cause a conflict. If the key does not work, use [the active `/plan` menu](command-workflows.md#questionnaires-and-free-discussion) when idle.

### Remember interaction mode

**Remember interaction mode** is on by default. When you switch between questionnaires and free discussion, Plan mode saves the choice in `pi-plan-mode.json`. New workflows use that choice, including after a restart or in a new session that uses the same Pi agent directory. If no choice is saved, new workflows start with questionnaires.

To always start with questionnaires, turn off **Remember interaction mode** in `/plan settings` or set `"rememberInteractionMode": false` in `pi-plan-mode.json`. This stops using and updating the saved choice without erasing it. It does not change an active workflow or override a restored workflow's mode.

To start with free discussion before switching modes for the first time, set `"lastInteractionMode": "discussion"` in `pi-plan-mode.json` and leave remembering on. The accepted values are `"questions"` and `"discussion"`. When you turn remembering back on during an active Plan, Settings saves the current mode if there is no saved choice. A failed save does not undo a switch in the active workflow.

### Safe shell subcommands

`safeSubcommands` maps command prefixes to subcommand prefixes that the user chooses to trust within individual parsed segments of limited `bash` and `powershell` commands.
For example, `"kubectl": ["get", "apply"]` trusts segments beginning with `kubectl get` or `kubectl apply`, while `"npm": ["run inspect-custom"]` trusts segments beginning with `npm run inspect-custom`.
Command keys and subcommand entries are trimmed and must be non-empty strings.
Matches are literal and case-sensitive after surrounding whitespace in each segment is removed.
A match requires the complete `<command> <subcommand>` prefix followed by a token boundary, so `"kubectl": ["apply"]` does not match `kubectl applies`; extra whitespace or quotes inside the prefix do not match.
Duplicate values and command keys that become equal after trimming are merged in first-seen order.
Omitted `safeSubcommands`, an empty object, and empty arrays preserve the default policy.

Plan mode parses the complete submission before considering any configured exemption.
Bash supports `&&`, `||`, `;`, and `|`; PowerShell supports `;` and `|`, not `&&` or `||`.
Every segment must either match its own configured prefix or pass the built-in reviewed policy, regardless of its position in the chain.
For example, `"kubectl": ["apply"]` permits `git status && kubectl apply -f deployment.yaml` but does not permit `kubectl apply -f deployment.yaml && rm -rf build` unless the second segment is also explicitly trusted.
Parser-unsupported syntax remains blocked even after a trusted prefix, including unquoted redirects, multiline input, and unquoted substitutions such as `kubectl apply $(cat generated-args)`.

A matching segment bypasses command and argument checks: `"gh": ["pr view"]` still permits `gh pr view 218 --web`, and `"kubectl": ["apply"]` still permits deployment changes.
Parser-accepted Bash arguments remain trusted, including variable expansion and double-quoted substitutions; an argument such as `"$(touch output)"` can itself execute code.
The setting can therefore allow arbitrary code execution with Pi's permissions within a trusted segment.
It is not a sandbox, confirmation gate, or read-only guarantee.
Choose entries that are as specific as your workflow permits, and configure them only for commands and repositories you fully trust.

**Migration from whole-command trust:** a configured prefix no longer exempts trailing commands or unsupported syntax.
Simple configured commands continue to work; for supported chains, each additional segment must be reviewed independently or explicitly trusted through its own narrow entry.
Run workflows requiring redirects, multiline input, or other unsupported syntax outside Plan mode after review rather than relying on the old bypass.
The JSON schema and settings file do not need migration.

Segments that do not match still use the built-in fail-closed reviewed policy.
That default policy includes Git `status`, `log`, `diff`, `show`, `branch`, `remote`, `ls-files`, and `grep`, with command-specific argument checks.
It rejects output and input redirects, shell expansion and substitution (except the fixed `rg` file lists below), explicit pager or browser requests, explicit external diff, textconv, filter, or signature helpers, mutating flags, malformed command layouts, and any parsed chain containing an unsafe segment.
Read-dominant Git validators accept ordinary inspection flags without requiring `--no-textconv` or `--no-ext-diff`; Git may therefore invoke a helper configured by the user or trusted repository even when the command does not request one explicitly.
Use the negative flags when you want to suppress those configured helpers.
Mixed read/write surfaces remain narrower: use `git remote show -n` to avoid invoking a transport helper, while mutating `branch` and `remote` forms remain blocked unless explicitly trusted through `safeSubcommands`.

Read-only does not mean private: Git inspection can expose repository history and tracked secrets, while configured commands can expose or modify any data available to Pi's process.
A built-in-policy `git -C <path>` inspection is accepted only when the path keeps Git in Pi's current working directory.
The default policy reduces accidental mutation and cross-repository executable configuration; configured `safeSubcommands` bypass command and argument protection only within matching segments.
A non-object `safeSubcommands`, empty command or subcommand string, non-array value, or non-string entry invalidates the entire settings file and triggers the normal warning/default fallback on session start.

#### Bash diagnostics

The default policy allows `true`, `readlink`, `cut`, `nl`, `fgrep`, `free`, `nproc`, `md5sum`, `objdump`, and `findmnt`. Of these commands, `nl`, `fgrep`, `objdump`, and `findmnt` accept the separate `-i` flag.

Use `test -f <path>` to check for a regular file. Supply one literal path. Use ASCII letters, digits, underscores, dots, slashes, or hyphens for an unquoted path. Quote other paths, for example `test -f 'release notes.md'`. The default policy blocks other `test` expressions, including variable checks.

#### Fixed file lists in `rg`

When Plan mode permits native `bash`, it can rewrite a fixed file list such as `rg -n 'entry' src/{index,tools}.ts` to `rg -n 'entry' 'src/index.ts' 'src/tools.ts'`. You do not need `safeSubcommands` for this form.

- Use `rg` with optional `-n`, then a non-empty, single-quoted pattern that does not start with `-`, then unquoted literal relative paths.
- Put at most one comma-separated group in each file name, after a directory prefix. Use ASCII letters, digits, underscores, dots, and hyphens in path components. Components must not start with a hyphen or be `.` or `..`.
- Use at most 32 alternatives per group and 128 expanded paths per Bash call. Ranges, nested groups, wildcards, and variables stay unsupported by the built-in policy.

Plan mode keeps path order and checks the whole command, including pipelines and command lists, before running it. It does not rewrite commands already accepted by the policy, or apply this rewrite to PowerShell or to an extension that overrides `bash`.

### Thinking level

Plan mode inherits Pi's current thinking level by default.
Set `thinkingLevel` to request a fixed level only while Plan mode is active.
Supported values are `inherit`, `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`.
The extension snapshots the prior level and restores it on exit only if the level still matches the value it applied; a manual change made during Plan mode is preserved.
A Settings save does not change Pi's current or default thinking level and takes effect only when the next Plan workflow starts.

Settings saves are serialized in invocation order inside one Pi process.
Each save re-reads the latest valid document, preserves unknown top-level fields and unedited `safeSubcommands`, then publishes through a same-directory temporary file and rename.
If there is no settings file, switching interaction modes while remembering is on creates it. Starting, restoring, or leaving a workflow does not save a choice.
Invalid JSON, invalid values, oversized content, non-regular files, and read failures make Settings read-only; the existing bytes and previous effective settings remain.
This in-process queue is not a cross-process lock, so concurrent separate Pi processes can still race.

Invalid settings produce a warning and fall back to inherited Plan thinking, available safe-built-in tool defaults, `clear-on-start`, same-as-plan fresh runtime choices, and `PLAN.md`.
Compatibility: a valid legacy `plan-mode.json` remains readable with a warning and is never modified automatically.
When the extension saves a setting while only the legacy file exists, it creates canonical `pi-plan-mode.json` from the complete legacy document, applies the change, preserves unknown fields, and leaves the legacy file untouched.
If both files exist, the canonical filename takes precedence.
