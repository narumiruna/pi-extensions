# 🚀 pi-starship — Build Pi's Footer with Starship-style TOML

[![npm](https://img.shields.io/npm/v/@narumitw/pi-starship)](https://www.npmjs.com/package/@narumitw/pi-starship) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Build a customizable Pi footer with Starship-style TOML, native Pi modules, conditional formats, palettes, and responsive multiline layout.
The extension parses and renders the footer itself, so it does not need the `starship` executable or a shell prompt.

![Starship preset picker highlighting Lualine Bubbles with workspace, Git branch, model, thinking level, and context usage in the live footer](https://github.com/user-attachments/assets/63e03e63-91d8-4a65-93ff-13cf74eb1b85)

Open `/starship` → **Presets** and highlight **Lualine Bubbles** to preview the
footer without applying it.

> **Different package:** The unscoped npm package `pi-starship` delegates to the Starship binary.
> This package is `@narumitw/pi-starship` and renders Pi-specific modules natively.

## ✨ Features

- Keeps Pi's native footer until settings are saved and offers Starship, Lualine, Tmux, Powerlevel10k, and Oh My Posh-inspired presets plus a Pi-native Minimal preset.
- Supports root and module formats, conditional groups, `$all`, styles, palettes, and width-aware `$fill` alignment.
- Selects provider, model, and thinking styles from exact runtime values with ordered module rules.
- Provides Pi, model, usage, Git, pull request, package, language, environment, deployment, cloud, and execution modules, with usage totals including persisted cache warming.
- Shows the current branch's GitLab merge request, pipeline, and confirmed review status after opt-in.
- Offers an opt-in `tokens_per_second` module for the latest completed response's average output rate.
- Offers opt-in Jujutsu, native RAM/optional Linux swap, and Linux sysfs battery modules, all disabled by default.
- Wraps native multiline layouts to terminal width, with an ellipsis fallback for a grapheme wider than the terminal.
- Keeps rendering pure while refreshing filesystem, process, and network-derived data through bounded caches.
- Styles the main input editor's top and bottom borders independently, including the native Working label.
- Uses `/starship` for named TOML profiles, live previews, presets, customization, and recovery history.
- Offers a separate configuration chat with the bundled skill and draft-only file tools; valid edits preview immediately without reload.
- Shares settings through unlisted GitHub Gists and reviews imported settings before replacement.
- Bundles the authoritative configuration skill and references for editing `pi-starship.toml` or answering setup questions.
- Loads a generated split runtime to reduce Pi package startup work.

## 📦 Install

```bash
pi install npm:@narumitw/pi-starship
```

Try the published package without installing it permanently:

```bash
pi -e npm:@narumitw/pi-starship
```

Build the generated runtime and try the local package from this repository:

```bash
npm --workspace @narumitw/pi-starship run build
pi -e ./packages/pi-starship
```

The package declares `dist/index.ts`, so build an unbuilt local checkout before Pi loads the package directory.
Install only from sources you trust because Pi extensions and skills run with Pi's permissions.
Do not enable this with `@narumitw/pi-statusline`: both own Pi's footer, and Pi does not arbitrate that conflict.

## 🚀 Quick start

Start Pi with the extension to keep Pi's native footer without creating a settings file.
Run `/starship` and choose **Configure with agent** for edits and explanations, or choose a preset.

Open **Presets** for connected Powerline segments, rounded Bubbles, Slanted Gaps, Catppuccin and Dracula Tmux, Lean, and Atomic layouts.
The picker marks Nerd Font requirements; some layouts use two rows and wrap at narrow widths.
Preset updates do not rewrite an already applied footer or saved profile. See [presets and adaptation notes](./skills/configure-pi-starship/references/configuration.md#-presets).

The bundled configuration skill is manual-only and is not available for automatic model invocation.
Run `/skill:configure-pi-starship` before asking Pi to explain or edit `pi-starship.toml`:

```text
/skill:configure-pi-starship explain the aws module
/skill:configure-pi-starship enable the directory and git_branch modules
```

The skill was renamed from `configuring-pi-starship`; use `/skill:configure-pi-starship` instead of the old invocation.
The skill loads the relevant reference and validates file edits.
For a separate preview-only conversation, open `/starship` → **Configure with agent** instead.
It does not cover general TOML, shell Starship configuration, extension source development, or unrelated footer work.

## 💬 Commands

| Command | Purpose |
| --- | --- |
| `/starship` | Configure with agent, manage profiles, preview presets, or recover settings; RPC shows help. |
| `/starship settings` | Edit, preview, and confirm TOML; RPC shows the file path. |
| `/starship status` | Show the configuration source, path, and diagnostics. |
| `/starship help` | Show command and configuration help. |

All routes support TUI and RPC with the exceptions above and reject unknown or trailing arguments.
Print and JSON modes produce no command output; the footer runs only in TUI mode.
Profiles, history, preset selection, configuration chat, and Gist sharing and import are menu-only, not extra subcommands.
**Restore built-in…** archives the exact settings bytes in History, removes the active settings document, and returns to Pi's native footer. It requires an existing document, including a saved built-in Starship example.
Configuration shows source, path, health, and warnings above its reload, Gist, and History operations. Configured selection page-up/page-down actions scroll long summaries without changing the selected operation.

## ⚙️ Settings

The package bundles the `configure-pi-starship` skill as the authoritative configuration guide for users and agents.
Invoke `/skill:configure-pi-starship` before asking Pi how to configure the footer or edit `pi-starship.toml`.
The skill answers from its references and consults the bundled source only when the public documentation does not cover a question.

Read the references directly when preferred:

- [Configuration and format](./skills/configure-pi-starship/references/configuration.md) — settings schema, validation and fallback behavior, presets, examples, format grammar, styles, palettes, and display thresholds.
- [Complete module catalog](./skills/configure-pi-starship/references/module-catalog.md) — exact variables, default formats, symbols, enabled state, style fields, display defaults, option types, ranges, and enum values.
- [Module behavior](./skills/configure-pi-starship/references/modules.md) — reachability, exact detection defaults, command gates, output semantics, aliases, truncation, and module-specific behavior.
- [Runtime and security](./skills/configure-pi-starship/references/runtime-and-security.md) — network and command execution, local metadata, cloud and deployment context, fill layout, refresh behavior, and limitations.

The only configuration source remains `<getAgentDir()>/pi-starship.toml`.
A minimal custom document can select and style only the modules it needs:

```toml
format = "$model$directory$git_branch"

[model]
style = "bold blue"
```

Use `fg:pi:accent` to follow Pi's active theme; see [Pi theme colors](./skills/configure-pi-starship/references/configuration.md#pi-theme-colors).
Provider, model, and thinking modules also accept ordered exact-match `style_rules`.
Place an exact Pi status key in the root `format` with `${extension_status.usage}`; `$extension_status` (including through `$all`) keeps the remaining statuses.
Use `[extension_status.styles]` for raw-key colors in both forms; quote dotted keys such as `"example.worker"` and keep `namespace:*` for colon wildcards.
Unmatched statuses keep the module style.
See [Individual extension statuses](./skills/configure-pi-starship/references/configuration.md#individual-extension-statuses) for layout examples, limits, and icon/style rules.
Use `/starship` for interactive configuration, preview, diagnostics, presets, and recovery.
Manual file edits load at the next `session_start`, including `/reload`.

The built-in Starship example remains an editing seed; saving it enables a Starship footer, not Pi's native footer.
Module references cover bounded regex substitutions/context rules, component version formats, Git templates/controls, clock zones/ranges, Python argv alternatives, environment detectors, requirement styling, and private-package visibility.
The six Jujutsu/system modules require explicit `disabled = false` plus a root reference or `$all`; see [module behavior](./skills/configure-pi-starship/references/modules.md#jujutsu-modules).

To show response-average output throughput, add `$tokens_per_second` to the root `format` and set `[tokens_per_second].disabled = false`.
It is disabled by default and uses Pi's recorded output tokens and response duration, including request latency rather than only token generation.
See [tokens per second](./skills/configure-pi-starship/references/modules.md#tokens-per-second) for an example and missing-data behavior.

The cost module preserves its numeric format and can show provider-total provenance through the optional `$source` variable.
See [usage semantics](./skills/configure-pi-starship/references/modules.md#usage-semantics) for `provider` versus `unconfirmed`, mixed and older sessions, and the separation from account quotas and balances.

### GitLab merge requests

Install the GitLab CLI (`glab`) and run `glab auth login` before enabling this module. For a self-managed instance, use `glab auth login --hostname gitlab.example.com` with your instance hostname.
Applying these settings opts in to read-only network queries against the instance selected by `glab` from the current checkout:

```toml
format = "$git_branch$gitlab_mr"

[gitlab_mr]
disabled = false
```

The module is disabled by default. Setting `disabled = false` also makes it available through `$all`; set `disabled = true` and apply to stop queries even when `$all` is present.
In a branch with a merge request (MR), the footer can show `MR !42 · ×` for a failed pipeline. If no MR is available, the module is empty; if only review data is missing or inconclusive, the review marker is empty.
See [module behavior](./skills/configure-pi-starship/references/modules.md#gitlab-merge-requests) for status symbols and format options.

## Main editor borders

Add either table to `pi-starship.toml`. Keep the root `format` (the footer layout) above any tables.

```toml
[editor.top_border]
symbol = '━'
style = 'pi:thinkingHigh'
format = '$fill'
working_format = '$fill([ $working ](bold pi:accent))$fill'

[editor.bottom_border]
symbol = '─'
style = 'fg:pi:muted bg:236'
format = '$fill[ Pi ](bold pi:muted)$fill'
```

The borders support `symbol`, `style`, and a one-line `format` with `$fill`. Only the top border supports `working_format` with `$working`, Pi's current spinner and message. Omit that field to keep Working unchanged.

Border customization uses the editor hooks verified on Pi 1.9.0. If your Pi version lacks them or another extension owns the editor, the footer still works. Pi also keeps its native borders when it needs to show scroll hints, non-Working statuses, or a Working label that does not fit the custom layout.

Previews show only the footer. To restore Pi's editor borders without changing the footer, remove the border tables and use **Configuration** → **Reload from disk…** in `/starship`. See the [border reference](./skills/configure-pi-starship/references/configuration.md#main-editor-borders) for defaults and validation.

## 🧠 Configuration chat

Open `/starship` → **Configure with agent** to adjust the footer or main editor borders in a separate, temporary conversation.
The agent explicitly loads `configure-pi-starship` and uses the model and thinking level selected when the chat opens, through Pi's current provider authentication.
The main conversation, tools, and model selection are unchanged; the chat is not persisted and has no automatic compaction or retry workflow.
Its usage is separate from the main session's usage totals.

The agent has `read`, `write`, and `edit`, but no shell tool.
Reads are limited to immutable disk and loaded-settings snapshots, normalized active TOML, configuration diagnostics, module inspection, the private draft, and bundled configuration skill/source documents; writes and edits can change only the private draft, limited to 64 KiB.
Active-state snapshots are fixed when the chat opens, not continuously current; draft previews do not update them. Module inspection uses existing runtime data without starting collectors and reports when the footer is unavailable.
The disk baseline can differ from the loaded document after external edits. The ordinary main-session skill does not gain live runtime access; use this chat for active-state questions.
Each valid edit updates the footer preview immediately, without `/reload`; an invalid edit returns diagnostics and retains the last valid preview until repaired.
Previews use cached runtime data and do not start module commands or network requests.
These tool limits are not an operating-system sandbox for extension code.

The native editor retains editing, newline, submission, and large-paste behavior.
While the agent runs, normal submission queues a steering message for the next assistant turn; `app.message.followUp` queues a message after the current task finishes.
The default follow-up key is Alt+Enter, or Ctrl+Q on Windows and WSL; when idle, it submits normally.
Tool output starts with the main conversation's current expansion setting (collapsed by default in Pi). Ctrl+O follows `app.tools.expand` and changes only this side thread; its setting is retained when returning from review or profile selection. Completed tool blocks also support native click-to-toggle behavior.
Tool arguments, progress, results, errors, and edit previews use Pi's built-in read/write/edit renderers and lifecycle. Edit previews can read only the owned draft. Native renderer rules still apply: Ctrl+O does not force an edit diff to collapse if Pi's edit renderer keeps it visible.
Pending messages appear in gray above the editor, with a count on its upper border; the view shows at most three pending rows.
Use `app.message.dequeue` (Alt+Up, or Alt+Q on Windows and WSL) to restore queued messages to the editor.
These message shortcuts use Pi's configured bindings and native precedence, including explicit history actions taking priority.
The configured cancel action stops an active response and restores undelivered messages to the editor; when idle, it leaves the conversation open without opening a menu.
Failed or aborted responses also restore undelivered messages without restarting automatically.
Editor actions win conflicting cancel bindings, and Escape remains a stop fallback unless assigned to an editor action.
Ambiguous legacy Backspace bytes stay with the editor, including when cancel is bound to Ctrl+H or Ctrl+Backspace.
Unambiguous Kitty or modifyOtherKeys input still follows the configured cancel binding when no editor or viewport action owns it.
Ctrl+C discards the entire flow, including when cancellation is remapped, and restores the current session's active footer.
The fullscreen chat uses a Starship-owned `TuiAltScreen` with Pi's native user, assistant, and tool message components, including Markdown, user-message backgrounds, and message spacing.
A native `ScrollView` holds the history; queued messages, the editor, diagnostics, and footer preview stay in a fixed bottom dock.
Use the mouse wheel or configured `tui.altScreen.*` viewport actions to scroll history, including `tui.altScreen.pageUp` and `tui.altScreen.pageDown`.
This intentionally replaces history paging through `tui.editor.pageUp` and `tui.editor.pageDown`; move custom history paging bindings to the corresponding `tui.altScreen.*` actions.
The editor retains its native editing bindings; native viewport actions take priority when bindings conflict.
Short gray labels on the editor borders show draft status and controls.
The full-width preview has no extra separator, with its last line at the terminal bottom, matching the saved footer's position.
At short heights, error details yield first; if the whole preview cannot fit beside the editor, it is hidden rather than clipped.
The view shows recent output with read-only tool results and the current local expansion setting.
Choose **Continue** in the exact-draft save review; cancelling discards the temporary draft but keeps any previously saved profile.

**The agent never writes the active settings file or profiles.** When idle with a valid draft, press **Ctrl+S** to save it as a profile; the gray editor-border hint shows the active save key.
If Ctrl+S conflicts with a native editing, cancel, or message action, **F2** is used instead. If both are reserved, saving is unavailable until one shortcut is free; no save shortcut is shown.
Review the exact draft, then choose a destination from **Save draft to a profile**. Choose the first row, **New profile…**, and enter an unused name to create a profile. You can search the list to select an existing profile. The list omits unreadable files; you can still save under an unused name.
Selecting an existing profile or entering its name asks you to confirm replacement of the complete saved file. The list and confirmation show repeated spaces and other whitespace as escape sequences, such as `\u2028`, so distinct names stay distinguishable. If the file changes while you confirm, Starship does not replace it. Repair invalid profiles from **Profiles** first. To keep both versions, save under a new name.
A separate confirmation asks whether to apply the saved profile without reload. Applying updates the footer and configured main editor borders and retains the previous active document in History.
Declining closes the chat, keeps the saved profile, and leaves active settings unchanged; an application failure also retains the profile.
Applying can start enabled module commands and network requests; review those settings first.
Cancelling profile selection, naming, or replacement returns to the chat with the draft intact. Closing, discarding, session replacement, or shutdown removes the temporary draft, not a previously saved profile.
Detected changes to disk, loaded settings, or the saved profile block stale application; this is not a cross-process lock.
Saving a repair of an invalid original document requires an explicit repair warning in the confirmation.

The parent TUI is suspended while the chat owns the shared terminal; only one renderer is active at a time.
Terminal ownership returns before the parent-hosted draft review, profile selection, and confirmation screens open.
This intentionally deviates from Pi's guidance not to create a second terminal renderer in an extension: Starship uses a separate fullscreen host for native history scrolling and a fixed dock, with lifecycle tests required for safe ownership transfer.
It is not a claim of official support or a diagnosis or verified fix of the originally reported wheel/key failure.
See [Configuration chat runtime](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-starship/docs/configuration-chat-runtime.md) in the repository for ownership rules, verification evidence, and the maintainer's physical-terminal checklist. The [shared fullscreen handoff record](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/docs/fullscreen-handoff.md) records the Kit extraction's two-consumer proof, checks, and physical/release limits; it does not change chat permissions, input policy, or save behavior.

Your chat input, settings and runtime module snapshots read by the agent, local paths, and tool results are sent to the selected model provider.
Do not include secrets in the draft or conversation.
This flow requires TUI mode and a model whose provider supports normal tool calls; it does not load parent extensions, project instructions, MCP tools, or the main transcript into the child.

## 🗃️ Profiles and history

Open `/starship` → **Profiles** to save the current TOML under a name, edit it, duplicate it, rename it, or delete it.
Moving the selection previews that document in the footer without saving, running commands, or starting network requests.
Previews use existing runtime data; modules with no available data can be empty.
Applying a profile requires confirmation and replaces the complete active document.
Editing can save only the profile or save and apply it; a saved profile remains available if the later application fails.

Profiles are independent copies, not live links: editing or deleting a saved profile does not change the current footer.
Comments and unknown fields are preserved.
The active file remains `<getAgentDir()>/pi-starship.toml`; named documents are stored under `<getAgentDir()>/pi-starship/profiles/<name>.toml`.
For the default Pi directory, this is `~/.pi/agent/pi-starship/profiles/`.

Open **Configuration** → **History** to review recovery copies, preview and restore a document, save it as a profile, or delete a new history entry after confirmation.
Managed replacements preserve the previous document before writing the new one; a backup failure blocks replacement.
New recovery copies use `<getAgentDir()>/pi-starship/history/`; existing timestamped skill backups remain in place and are available read-only.
History is not automatically pruned and is not a complete record of arbitrary external file edits.
Ordinary session startup remains read-only.

Escape returns one level and Ctrl+C closes the flow; temporary previews are removed without undoing an already confirmed save.
Profile and history files can contain sensitive settings or local paths; new documents use private file permissions on POSIX.
Storage serializes in-process work and rejects detected changes during review, but does not lock out external editors.
See [Configuration and format](./skills/configure-pi-starship/references/configuration.md) for naming, conflicts, and recovery limits.

## 🔗 Share and import settings

In TUI mode, open `/starship` → **Configuration** and select **Share settings as Gist…** or **Import settings from Gist…**.
Install GitHub CLI (`gh`) and run `gh auth login` for github.com with Gist access first; pi-starship uses that authentication and stores no GitHub credentials.

Sharing reviews the exact loaded TOML, including comments and unknown fields, then asks permission to upload a new unlisted Gist with a `pi-starship.toml` file.
With no settings file, it shares the built-in example without creating a local file.
**Unlisted is not private: anyone with the link can read it. Remove secrets and local paths before sharing.**
The result is a shareable Gist URL; existing Gists are never updated.

Import accepts a Gist ID or an `https://gist.github.com/<owner>/<id>` link and reads only `pi-starship.toml`.
It validates the TOML, shows the full document for review, then previews the footer and asks permission to replace the entire local settings document.
Review untrusted settings carefully: they can enable command execution and network requests.
A successful import applies immediately, preserves the imported bytes, and retains a recovery copy of the previous document; application failure attempts to restore the previous document and footer.
Concurrent in-process settings changes or disk changes during review block the import; this is not a cross-process lock.

Only github.com Gists are supported, with a 64 KiB document limit, a 512 KiB API response limit, and a 30-second request timeout.
Incomplete or truncated files are rejected without following raw-file URLs.
Escape or Ctrl+C cancels a request, and session replacement or shutdown stops owned work.
Cancelling or losing an upload response cannot undo a Gist already created on GitHub: check your Gists before retrying.

## 🔒 Security and privacy

Some opt-in modules read local development, deployment, cloud, host, user, or system metadata, run bounded local commands, or query GitHub through `gh`.
Review [Runtime and security](./skills/configure-pi-starship/references/runtime-and-security.md) before enabling them or accepting imported settings, especially configured Python executables/arguments and environment detector names.

When enabled and reachable, `$gitlab_mr` can send repository and branch identifiers and MR queries to the checkout's GitLab instance. It polls every 60 seconds while the custom footer is active. It uses existing `glab` credentials and ignores token and routing overrides from the environment. See [GitLab runtime and security](./skills/configure-pi-starship/references/runtime-and-security.md#gitlab-merge-requests).

Jujutsu reads the recorded change without snapshotting dirty files or integrating operations.
Battery is Linux sysfs only; memory uses native RAM totals with Linux swap only when requested.
Physical battery-state transitions remain unverified; no cross-platform battery support is claimed.

## 🚧 Limitations

pi-starship is Starship-inspired rather than fully compatible with shell Starship.
The complete supported and intentionally omitted behavior is documented in [Runtime and security](./skills/configure-pi-starship/references/runtime-and-security.md).

## ➕ Adding a module

Create `src/modules/<name>.ts` with its format variables, defaults, and runtime value resolver, then register it in display order in `src/modules/catalog.ts`.
Configuration names, validation variables, defaults, and `$all` ordering are derived from that catalog.
Add the module to the built-in root format only when it should be visible by default, then document and test its user-facing values.
Keep `extension_status` last in the catalog so arbitrary third-party statuses follow native module output.

## 🔎 Keywords

Pi Coding Agent, Starship statusline, Starship TOML, terminal footer, native statusline, configuration editing, agent skill, GitHub pull request, GitLab merge request, prompt cache, cache hit rate, Pi extension

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
Preset source attribution and applicable third-party licenses are included in [`NOTICES.md`](./NOTICES.md).
