# 🖼️ pi-illustrate

[![npm](https://img.shields.io/npm/v/@narumitw/pi-illustrate)](https://www.npmjs.com/package/@narumitw/pi-illustrate)
[![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Preview static SVG and Mermaid diagrams in Pi through the Kitty graphics protocol. Mermaid rendering uses the local [Pele](https://pele.run) library, not a remote service.

## ✨ Features

- Preview diagrams inline without opening a browser or writing image files to the project.
- Match Mermaid colors to Pi's light or dark appearance.
- Choose per tool call whether to share a diagram image with the model.

## 📦 Install

Extensions run with Pi's permissions. Review the source before loading it. A terminal that Pi recognizes as Kitty-capable is required; tmux, screen, and iTerm2 image transport are not supported. System fonts must cover the text in the diagram.

From the repository root:

```bash
npm install
npm run build
pi -e ./packages/pi-illustrate
```

To keep this local checkout installed:

```bash
pi install ./packages/pi-illustrate
```

To install or try the npm package:

```bash
pi install npm:@narumitw/pi-illustrate
pi -e npm:@narumitw/pi-illustrate
```

## 🚀 Quick start

In a Kitty-capable Pi TUI, ask the model to call `illustrate_mermaid` with this source:

```mermaid
flowchart LR
  A[Input] --> B[SVG] --> C[Terminal preview]
```

Open `/illustrate` to check terminal status or change the default width and Mermaid appearance. For a self-contained static SVG, ask for `illustrate_svg` with the diagram text in `svg`.

For example, to fit a Mermaid diagram to the available width without sharing the image:

```json
{
  "source": "flowchart LR\n  A[輸入] --> B[預覽]",
  "cols": "auto",
  "sendToModel": false
}
```

Set `sendToModel: true` only if you want the model to receive a PNG snapshot. This requires image input support and can use image tokens. Hiding inline images in Pi does not prevent delivery, and later preview changes do not update a snapshot already sent.

## ⚙️ Settings

Use `/illustrate` → **Settings**. With Pi's `system` theme, automatic Mermaid appearance depends on the terminal information Pi receives. A fixed Pi theme follows its own appearance instead.

If you edit `~/.pi/agent/pi-illustrate.json` (or the equivalent in your Pi agent directory), avoid concurrent edits from other Pi processes. Run `/reload` to apply manual changes.

## 🔒 Security and privacy

Rendering is local, but normal agent requests still use your selected provider. Pi can store diagram arguments, SVG data, and requested PNG snapshots in the session. Do not include secrets you do not want stored or sent to the model. `sendToModel: false` excludes image bytes, not the original arguments or textual tool result.

Use self-contained static SVG without external resources, scripts, or HTML. The rendering process provides cancellation, not a security sandbox. Its JavaScript heap limit does not bound native memory, and the preview cache budget does not cover Pi's transcript or session storage.

## 🚧 Limitations

Pele has its own Mermaid-compatible syntax, layout, and visual style; it is not a pixel-identical Mermaid.js replacement. For SVG that combines `<use>` with CSS variables, flatten the references or use fixed presentation values.

Pi can fail to detect images through terminal multiplexers or SSH. This package does not force global terminal capability overrides. Cached cell pixels can be estimates or become stale after font zoom. Missing system fonts can change label metrics or show missing glyphs, especially for CJK and emoji.

Large previews can look upscaled when they reach the raster resolution limit.

Automated tests cover rendering and protocol data, not physical terminal acceptance. See [verification and external handoff](./docs/verification.md) for remaining visual, platform, and release checks. No publication or release action is authorized by local verification.

## 🔎 Keywords

Pi, SVG, Mermaid, Pele, Kitty graphics, terminal images, diagram preview, dark mode.

## 📄 License

[MIT](./LICENSE).
