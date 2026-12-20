# 🚀 pi-starship — Build Pi's Footer with Starship-style TOML

[![npm](https://img.shields.io/npm/v/@narumitw/pi-starship)](https://www.npmjs.com/package/@narumitw/pi-starship) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Customize Pi's footer with Starship-style TOML. You don't need the `starship` executable or a shell prompt.

![Starship preset picker highlighting Lualine Bubbles with workspace, Git branch, model, thinking level, and context usage in the live footer](https://github.com/user-attachments/assets/63e03e63-91d8-4a65-93ff-13cf74eb1b85)

Open `/starship` → **Presets** and highlight **Lualine Bubbles** to preview the
footer without applying it.

> **Different package:** The unscoped npm package `pi-starship` delegates to the Starship binary.
> This package is `@narumitw/pi-starship` and renders Pi-specific modules natively.

## ✨ Features

- Start with a preset or design a multiline footer with Pi, Git, and usage information.
- Style the main editor borders independently of the footer.
- Preview changes in a separate configuration chat, save named profiles, or share settings through GitHub Gists.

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

Install only from sources you trust because Pi extensions and skills run with Pi's permissions.
Do not enable this with `@narumitw/pi-statusline`: both own Pi's footer, and Pi does not arbitrate that conflict.

## 🚀 Quick start

Run `/starship` in the TUI. Choose **Presets** to preview a layout, **Configure with agent** for guided changes, or `/starship settings` to edit TOML directly.
Check the Nerd Font requirement before choosing a [preset](./skills/configure-pi-starship/references/configuration.md#%EF%B8%8F-presets).
Preset updates do not rewrite an already applied footer or saved profile.

When editing TOML in `/starship settings`, **Presets**, or **Profiles** → **Edit TOML…**, follow the shortcuts shown in the dialog.
By default, **Ctrl+G** opens Pi's configured external editor, **Enter** validates and previews the draft, and **Esc** cancels the edit. Returning from the external editor only updates the draft. **Ctrl+C** closes the workflow.
On all platforms, use an editor command that waits until you finish editing. The dialog reads and removes the temporary file when the command exits. On Windows, use an `.exe` instead of a `.cmd` or `.bat` wrapper. If launch fails, the dialog keeps the draft without trying another editor.
Applying a footer or preset requires confirmation. **Save profile** updates only the saved copy. **Save profile and apply…** keeps that copy even if you cancel the apply step or it fails.

The bundled configuration skill is manual-only and is not available for automatic model invocation.
Run `/skill:configure-pi-starship` before asking Pi to explain or edit `pi-starship.toml`:

```text
/skill:configure-pi-starship explain the aws module
/skill:configure-pi-starship enable the directory and git_branch modules
```

The skill was renamed from `configuring-pi-starship`; use `/skill:configure-pi-starship` instead of the old invocation.
It does not cover general TOML, shell Starship configuration, extension source development, or unrelated footer work.

## ⚙️ Settings

Use the bundled skill as the authoritative configuration guide, or read its references directly:

- [Configuration and format](./skills/configure-pi-starship/references/configuration.md)
- [Complete module catalog](./skills/configure-pi-starship/references/module-catalog.md)
- [Module behavior](./skills/configure-pi-starship/references/modules.md)
- [Runtime and security](./skills/configure-pi-starship/references/runtime-and-security.md)

For example, to show only the model, directory, and Git branch in `<getAgentDir()>/pi-starship.toml`:

```toml
format = "$model$directory$git_branch"

[model]
style = "bold blue"
```

Use `fg:pi:accent` to follow Pi's active theme; see [Pi theme colors](./skills/configure-pi-starship/references/configuration.md#pi-theme-colors).
To place one extension's status separately, use `${extension_status.usage}` for the `usage` key and `$extension_status` for the rest.
Quote dotted keys such as `"example.worker"` in `[extension_status.styles]`. See [Individual extension statuses](./skills/configure-pi-starship/references/configuration.md#individual-extension-statuses).

Run `/reload` after manual edits. Use `/starship status` to check the active path and diagnostics.
To return to Pi's native footer, choose **Restore built-in…** in `/starship`. This removes the settings file after archiving it in History. Saving the built-in Starship example enables a custom footer instead.

When comparing models, remember that [tokens per second](./skills/configure-pi-starship/references/modules.md#tokens-per-second) includes request latency, not just generation time.
Session costs are separate from account quotas and balances. See [usage semantics](./skills/configure-pi-starship/references/modules.md#usage-semantics).

### GitLab merge requests

Install the GitLab CLI (`glab`) and run `glab auth login` before enabling this module. For a self-managed instance, use `glab auth login --hostname gitlab.example.com` with your instance hostname.
Applying these settings opts in to read-only network queries against the instance selected by `glab` from the current checkout:

```toml
format = "$git_branch$gitlab_mr"

[gitlab_mr]
disabled = false
```

To stop queries even with `$all`, set `disabled = true` and apply the change. See [module behavior](./skills/configure-pi-starship/references/modules.md#gitlab-merge-requests) for status symbols and format options.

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

Omit `working_format` to keep Pi's Working label unchanged.
Border customization uses editor hooks verified on Pi 1.9.0. If your Pi version lacks them or another extension owns the editor, the footer still works.

Previews show only the footer. To restore Pi's editor borders without changing the footer, remove the border tables and use **Configuration** → **Reload from disk…** in `/starship`. See the [border reference](./skills/configure-pi-starship/references/configuration.md#main-editor-borders) for defaults and validation.

## 🧠 Configuration chat

Open `/starship` → **Configure with agent** to adjust the footer or main editor borders in a separate, temporary conversation.
Use this chat rather than the main-session skill for questions about active modules.
The chat captures settings and module data when it opens. External edits can make the disk copy differ from the loaded document.
Previews use cached data without starting module commands or network requests.

**The agent can edit only a private draft, not active settings or profiles.** It has no shell tool. These limits are not an operating-system sandbox for extension code.
Your chat input, settings and runtime module snapshots read by the agent, local paths, and tool results are sent to the selected model provider.
Do not include secrets in the draft or conversation.
Use TUI mode and a model that supports tool calls.

While the agent runs, submit a message to steer the next turn or use `app.message.followUp` to wait until the current task finishes. Use `app.message.dequeue` to restore queued messages to the editor.
The cancel action stops a response. **Ctrl+C discards the whole flow**, even if cancellation is remapped.
To scroll history, use the mouse wheel or `tui.altScreen.*` actions. Move custom history paging bindings from `tui.editor.pageUp` and `tui.editor.pageDown` to `tui.altScreen.pageUp` and `tui.altScreen.pageDown`.

When the agent is idle and the draft is valid:

1. Press the save key shown on the editor border (**Ctrl+S** or **F2**). If neither is available, free one of those shortcuts.
2. Review the exact draft and choose **Continue**. Cancelling this review discards the draft.
3. Choose **New profile…** and enter an unused name to keep both versions, or confirm replacement of an existing profile. Repair invalid profiles from **Profiles** first.
4. Decide separately whether to apply the saved profile. If the original document is invalid, confirm only if you intended to repair it. Declining or failing to apply leaves the profile saved. Applying can start enabled module commands and network requests; review those settings first.

Starship intentionally deviates from Pi's guidance against a second terminal renderer to support native history scrolling with a fixed dock. Safe terminal transfer requires lifecycle tests.
This is not a claim of official support or a diagnosis or verified fix of the originally reported wheel/key failure.
See [Configuration chat runtime](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-starship/docs/configuration-chat-runtime.md) for ownership rules and the physical-terminal checklist, and the [shared fullscreen handoff record](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/docs/fullscreen-handoff.md) for release limits.

## 🗃️ Profiles and history

Open `/starship` → **Profiles** to save the current TOML under a name or preview another profile.
Profiles are independent copies, not live links. Applying one replaces the complete active document.

Use **Configuration** → **History** to preview and restore a recovery copy or save it as a profile. Earlier timestamped skill backups remain available read-only.
History is not automatically pruned and is not a complete record of external edits.
Escape returns one level and Ctrl+C closes the flow without undoing confirmed saves.

Profile and history files can contain sensitive settings or local paths. Avoid concurrent edits: storage checks for changes but does not lock out external editors.
See [Configuration and format](./skills/configure-pi-starship/references/configuration.md) for naming, conflicts, and recovery limits.

## 🔗 Share and import settings

In TUI mode, open `/starship` → **Configuration** and select **Share settings as Gist…** or **Import settings from Gist…**.
Install GitHub CLI (`gh`) and run `gh auth login` for github.com with Gist access first; pi-starship uses that authentication and stores no GitHub credentials.

Review the entire TOML document before sharing, including comments and unknown fields.
If there is no settings file, check that you want to share the built-in example.
**Unlisted is not private: anyone with the link can read it. Remove secrets and local paths before sharing.**

To import, enter a Gist ID or an `https://gist.github.com/<owner>/<id>` link for a Gist containing `pi-starship.toml`.
Review the document and preview before replacing your entire local configuration. Untrusted settings can enable command execution and network requests.

Cancelling or losing an upload response cannot undo a Gist already created on GitHub: check your Gists before retrying.

## 🔒 Security and privacy

Some opt-in modules read local development, deployment, cloud, host, user, or system metadata, run bounded local commands, or query GitHub through `gh`.
Review [Runtime and security](./skills/configure-pi-starship/references/runtime-and-security.md) before enabling them or accepting imported settings, especially configured Python executables/arguments and environment detector names.

When enabled and reachable, `$gitlab_mr` can repeatedly send repository and branch identifiers and MR queries to the checkout's GitLab instance. It uses existing `glab` credentials and ignores token and routing overrides from the environment. See [GitLab runtime and security](./skills/configure-pi-starship/references/runtime-and-security.md#gitlab-merge-requests).

[Jujutsu](./skills/configure-pi-starship/references/modules.md#jujutsu-modules) reads the recorded change without snapshotting dirty files or integrating operations.
Battery reporting requires Linux sysfs. Physical battery-state transitions remain unverified.

## 🚧 Limitations

pi-starship is Starship-inspired rather than fully compatible with shell Starship.
The complete supported and intentionally omitted behavior is documented in [Runtime and security](./skills/configure-pi-starship/references/runtime-and-security.md).

## ➕ Adding a module

Register new modules in display order in `src/modules/catalog.ts`. Add a module to the built-in root format only if it should be visible by default. Document and test its user-facing values.
Keep `extension_status` last in the catalog so arbitrary third-party statuses follow native module output.

## 🔎 Keywords

Pi Coding Agent, Starship statusline, Starship TOML, terminal footer, native statusline, configuration editing, agent skill, GitHub pull request, GitLab merge request, prompt cache, cache hit rate, Pi extension

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
Preset source attribution and applicable third-party licenses are included in [`NOTICES.md`](./NOTICES.md).
