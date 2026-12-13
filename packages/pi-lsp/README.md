# 🧠 pi-lsp — Run Targeted LSP Diagnostics and Fixes

[![npm](https://img.shields.io/npm/v/@narumitw/pi-lsp)](https://www.npmjs.com/package/@narumitw/pi-lsp) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Give Pi targeted Language Server Protocol diagnostics and source fixes during an edit.

## ✨ Features

- Combine complementary diagnostics from multiple language servers for the same file type.
- Preview a server's source fixes before writing changes.

## 📦 Install

```bash
pi install npm:@narumitw/pi-lsp
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-lsp
```

Build and try this package locally from the repository root:

```bash
npm --workspace @narumitw/pi-lsp run build
pi -e ./packages/pi-lsp
```

Pi extensions run with your user permissions.
Review extension source before installing it.

## 🚀 Quick start

Install at least one language server from the [built-in catalog](./docs/settings.md#built-in-servers) on `PATH`, then run `/lsp` to check command availability.

## 🎯 When to use pi-lsp

Use pi-lsp when a language server can answer a targeted question about the files being edited faster than the project's authoritative checks.
It is most useful when:

- a full-project lint or typecheck is slow, but only a few files need intermediate feedback;
- exact diagnostic ranges and severity are easier to act on than CLI output;
- a server provides a useful source action such as `source.fixAll` or `source.organizeImports`;
- a multi-language repository benefits from one configurable diagnostics interface.

First document the repository's authoritative format, lint, typecheck, build, and test commands in `AGENTS.md`.
Use pi-lsp for intermediate feedback, then run those authoritative commands before declaring the task complete.
If the repository checks are already fast and reliable, pi-lsp may add little value.

A practical workflow is:

1. Call `lsp_diagnostics` when targeted feedback is useful.
2. Optionally call `lsp_fix` for a server-supported source action.
3. Run the repository's authoritative validation commands before completion.
4. Use pre-commit hooks and CI as the final enforcement layer.

## ⚙️ Settings

A custom configuration replaces the built-in catalog. For example, to use only Ruff in a trusted project, save this as `.pi/pi-lsp.json` in the workspace:

```json
{
  "ruff": {
    "command": ["ruff", "server"],
    "extensions": [".py", ".pyi"]
  }
}
```

Read the [settings reference](./docs/settings.md) for the complete catalog, installation examples, global timeout, server options, multi-server configurations, and legacy migration.

## ⚠️ Tool changes

If you previously used `lsp_format`, switch to your project's formatter or a shell command.

## 🔒 Security and privacy

Language servers run with your permissions and inherit Pi's environment. Review commands, arguments, environment values, and initialization options in both user and project settings before use.

## 🚧 Limitations

- On Windows, prefer a native executable over a `.cmd` or `.bat` launcher when possible. Batch launchers cannot accept line breaks in arguments.
- This project has not demonstrated through benchmarks that LSP improves agent task success, latency, or tool use.
- Avoid concurrent edits to the same file. Cancelling a fix does not undo a completed write.
- Keep requests targeted to avoid large diagnostics and fix previews.

This guidance is informed by [Eric Traut's comment on LSP integration for coding agents](https://github.com/openai/codex/issues/8745#issuecomment-3713058579).
The comment notes that repository-native checks may already provide much of the useful verification.

## 🔎 Keywords

Pi extension, Pi Coding Agent, Language Server Protocol, LSP diagnostics, code actions, source fixes, configurable language servers, TypeScript Pi package.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
