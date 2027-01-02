# 🧭 Pi TUI Kit — Build Consistent Pi Extension Interfaces

[![npm](https://img.shields.io/npm/v/@narumitw/pi-tui-kit)](https://www.npmjs.com/package/@narumitw/pi-tui-kit)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Pi TUI Kit provides typed menus and interactions for independently installable [Pi](https://pi.dev) extensions.

## ✨ Features

- Define a menu once for Pi TUI and RPC, or use standalone interactions without a menu.
- Reuse navigation, rendering, and cancellation while keeping domain state in your extension.
- Edit multiline text with [`runEditor()`](./docs/api.md#multiline-editor). The dialog looks like Pi's editor and keeps long pastes intact through external edits.
- Use masked TUI input for secrets. Do not fall back to plaintext in RPC.

## 📦 Install

Install the library as a runtime dependency of the consuming extension package:

```bash
npm install @narumitw/pi-tui-kit
```

Use the package root for menus and interaction runners. When startup does not need the full Kit runtime, import a [focused subpath](./docs/api.md#-public-api).

## 🚀 Quick start

Define a typed screen and let Pi TUI Kit own its navigation and mode adaptation:

```ts
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { defineMenu, runMenu } from "@narumitw/pi-tui-kit";

const menu = defineMenu<undefined, "main", "unused">({
  start: "main",
  screens: {
    main: () => ({
      kind: "detail",
      title: "Example extension",
      lines: ["Ready"],
      hint: "close",
    }),
  },
  actions: { unused: async () => ({ kind: "stay" }) },
});

export function showMenu(ctx: ExtensionCommandContext) {
  return runMenu(ctx, menu, { getState: () => undefined });
}
```

## 🔗 Compatibility

Pi TUI Kit is a zero-major package, so caret ranges stop at the next minor release.
For example, `^0.40.0` accepts `0.40.0` and later patch releases but not `0.41.0`.
When an extension adopts an API from a later Kit minor, raise that extension's minimum compatible minor instead of using a broad `<1` range.
Otherwise an existing npm lock can retain an older Kit that lacks the required screen or contract.

Each consumer owns its compatibility range.
Review the APIs each extension imports and keep its tested minimum instead of synchronizing every consumer with the current Kit version.
Pi TUI Kit and its consumers version independently through Changesets.
A new Kit API and its consumers can share a Version PR only when Kit publishes first and its exact registry artifact is verified before dependent publication; otherwise release Kit before consumer adoption.
Declare Kit in that consumer so local hoisting cannot hide an incompatible or missing published dependency.

Kit normally requires two compatible consumers for a new screen or lifecycle API.
The maintainer requested default-aware selectors, standalone document review, and multi-select before consumer migration. Selector migrations remain deferred, and consumers still own default-setting persistence.

Codex Voice, Codex Imagegen, Fleet, Goal, Starship, and Statusline use `runEditor()` for standalone edits. Each extension validates the submitted text and decides whether to save, preview, send, or run it.

Other pre-adoption decisions:

- Full-source Copy addressed Starship's raw and effective TOML and Tool's exact schemas.
- Masked input addressed Sync's required credentials and Langfuse's optional blank-to-keep keys. Keep validation and storage in the consumer. A Langfuse migration must explicitly resolve plaintext RPC setup.
- The Mermaid Markdown transformer was designed for `pi-btw` side-thread transcripts.

Keep the Analytics document-search migration separate. See the [consumer consolidation audit](./docs/ui-consolidation-audit.md) for the BTW key normalization constraints and registry evidence. Global shortcut availability and a second paste parser remain deferred.
The [native alignment audit](./docs/core-alignment-audit.md#shared-helper-alignment) records the original API decisions.

For inline waiting indicators, use Pi 1.5 or later and a terminal with program-status support.

Kit screens follow Pi's fullscreen input ownership rather than replacing its transcript controls.
See [Fullscreen input and custom UI limits](./docs/api.md#fullscreen-input-and-custom-ui-limits) for paging, overlay focus, and program-status constraints.
The [selector and host-input audit](./docs/core-alignment-audit.md) records corrections, retained contracts, native-renderer tests, and unverified terminal paths.

## ⚡ Runtime performance

Keep Pi Coding Agent imports type-only to avoid evaluating a second agent runtime when a source-loaded extension opens its menu.
For [Mermaid Markdown](./docs/api.md#mermaid-markdown-transformers), await preparation and revalidate ownership before creating the synchronous transformer.

Repository maintainers can benchmark cold root and focused-subpath imports plus first action, code-review, Mermaid, and task frames in fresh serial processes:

```bash
npm run build --workspace @narumitw/pi-tui-kit
npm run benchmark:tui-kit-runtime -- --runs 5
```

## 📚 API guide

Use [`mountFullscreenLayout()`](./docs/api.md#temporary-fullscreen-layouts) to replace a layout on the current fullscreen renderer and restore it on close.
Use [`createFullscreenHandoff()`](./docs/fullscreen-handoff.md) only to transfer the terminal to a separate renderer.

Start with the [complete menu example](./docs/api.md#-complete-menu-example), then see the [API reference](./docs/api.md) for screen contracts, [mode differences](./docs/api.md#-runtime-and-mode-behavior), and [testing](./docs/api.md#-supported-testing-entrypoint).
For design examples, see [responsive lists](./docs/responsive-lists-uiux.md) and [editor status presentation](./docs/editor-status-presentation.md).

The consuming extension owns domain state, persistence, confirmations, and session signals.
Abort owned work on replacement or shutdown, honor each supplied signal, and revalidate mutable state after every `await`.
Keep raw action payloads separate from sanitized terminal display text.
[Full-source Copy](./docs/api.md#full-source-document-copy) can include sensitive text or controls hidden by the preview. Supply your own sensitivity policy and transport.

## 🧪 Local showcase

From the repository root, build Kit and start Pi with the local demo extension:

```bash
npm run showcase:tui-kit
```

Pi must be available on `PATH`. The repository-only demo runs with Pi's permissions. Use only synthetic values in secret examples. The demo does not change your Pi settings or session model.

In Pi TUI mode, run `/tui-kit-showcase` and type to filter the demos.
Try Copy twice: the first attempt deliberately fails so you can test recovery without writing to the system clipboard.
See the [showcase verification and release handoff](./docs/showcase-verification.md) for physical terminal steps and unverified paths.

Search for **Floating diff** to compare synthetic documents in a read-only overlay. With fullscreen mouse input, drag an edge or corner to resize, or drag the title to move. In either TUI mode, use the shortcuts shown in the title to change or restore the size. See the [floating diff verification](./docs/showcase-verification.md#floating-diff-prototype) for example frames.

## 🔎 Keywords

Pi library, Pi extension development, terminal UI, declarative menus, lifecycle-safe interactions, TypeScript.

## 📄 License

[MIT](./LICENSE) © narumiruna
