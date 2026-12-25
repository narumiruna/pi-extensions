# 🎨 pi-codex-imagegen

[![npm](https://img.shields.io/npm/v/@narumitw/pi-codex-imagegen)](https://www.npmjs.com/package/@narumitw/pi-codex-imagegen)
[![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Generate and edit images from Pi through the Codex image endpoints, without starting Codex CLI, an agent, or its plugins.

> **Endpoint:** The request contract is confirmed against [OpenAI Codex source](./docs/protocol.md#source-mapping). This uses an internal ChatGPT endpoint, not the public OpenAI Images API. Real account access and transparent output have not been verified. The endpoint can change or reject third-party clients. See the [verification guide](./docs/verification.md) for the remaining live checks.

## ✨ Features

- Generate an image manually or let the model generate one as part of a coding task.
- Edit up to five local or recent conversation images together with the same tool.
- Save the original image to a path you choose, even when Pi resizes the preview.

## 📦 Install

Extensions run with Pi's permissions. Review the source before installing or loading it.

Install from npm:

```bash
pi install npm:@narumitw/pi-codex-imagegen
```

Try it for one invocation:

```bash
pi -e npm:@narumitw/pi-codex-imagegen
```

From the repository root:

```bash
npm install
npm run build
pi -e ./packages/pi-codex-imagegen
```

To keep the local checkout installed instead of loading it for one invocation:

```bash
pi install ./packages/pi-codex-imagegen
```

The repository build prepares the Kit library used by the menu.

## 🚀 Quick start

In Pi's TUI, use `/login` to sign in to the `openai-codex` provider, then open `/codex-imagegen`, choose **Generate Image**, enter a prompt, and enter a destination such as `assets/fox.png`. Choose a new path unless you intend to overwrite an existing file.

The `openai` provider's login and a login held only by Codex CLI are not substitutes. This extension does not import `~/.codex/auth.json`. Your main Pi model can use another provider. Generation sends the prompt to ChatGPT and can consume account quota.

The prompt accepts up to 32,000 characters. Use **Shift+Enter** or **Ctrl+J** for a new line. **Ctrl+G** opens your external editor. Returning only updates the draft. **Esc** goes back to the menu; **Ctrl+C** closes it. Press **Enter** to continue to the output path. Generation starts only when you submit that path.

On all platforms, use an editor command that waits until you finish editing. The dialog reads and removes the temporary file when the command exits. On Windows, use an `.exe` instead of a `.cmd` or `.bat` wrapper. If launch fails, the dialog keeps the draft without trying another editor.

## 🛠️ Tools

Model access is **enabled by default**. For manual generation only, disable the tool in `/codex-imagegen` → Settings. Existing `toolEnabled: false` settings remain disabled.

To generate a new image, call `codex_imagegen` without references:

```json
{
  "prompt": "A simple fox logo",
  "path": "assets/fox.png"
}
```

**Image uploads are enabled by default**, including after an upgrade if `allowImageUploads` is missing. To prevent edits, turn off **Image uploads** in `/codex-imagegen` → Settings or set `"allowImageUploads": false`. Existing `false` settings stay in effect. Pi's `images.blockImages` also blocks edits.

Only the tool can edit images. For example, to edit a local file:

```json
{
  "prompt": "Add a red hat to the fox",
  "referencedImagePaths": ["assets/fox.png"],
  "path": "assets/fox-hat.png"
}
```

Use exactly one reference option for edits:

- `referencedImagePaths`: 1–5 local files in order. Use absolute paths or paths relative to the session working directory.
- `numLastImagesToInclude`: 1–5 recent images from the current conversation, oldest first. For example, replace the paths above with `"numLastImagesToInclude": 1` to edit the latest attachment or image result. The selected range can include unrelated images. If in doubt, attach the intended images again.

Inputs must be supported static PNG, JPEG or WebP images, at most 32 MiB combined. Missing or invalid inputs stop the edit rather than generating a new image.

Choose a path as you would for Pi's `write`. The filename does not select or convert the image format. See [Security and privacy](#-security-and-privacy) before allowing model access.

## ⚙️ Settings

Change settings while the session is idle. Escape does not undo saved changes. Changing model access can affect prompt caching.

For manual configuration, edit `pi-codex-imagegen.json` in Pi's agent directory (normally `~/.pi/agent`) and run `/reload`. For example, to disable the tool:

```json
{
  "toolEnabled": false
}
```

Repair invalid settings before enabling the tool. Avoid concurrent edits from separate Pi processes.

Use `transparentBackground` to request transparency. Actual alpha support depends on the provider.

## 🔒 Security and privacy

Generation sends the prompt and options to `https://chatgpt.com/backend-api/codex/images/generations`. Edits send those fields and the selected image bytes, including any embedded metadata, to `https://chatgpt.com/backend-api/codex/images/edits`. Neither request adds local paths or conversation text. Pi OAuth supplies the token and account header. Provider denials are not a reason to bypass policy.

By default, the model can select and upload images to ChatGPT for edits without asking each time. Local reads follow symlinks and can reach files outside the project. Recent images come from Pi's active session context, not the entire session file, and may be resized previews. Use a local path when original bytes matter.

Output follows Pi's `write` behavior. Existing files are overwritten and symlinks can direct writes outside the project. Parent directories can be created even if generation fails.

Destination checks before generation do not reserve the path against concurrent changes. Writes are not atomic or rolled back: a write failure or cancellation can leave an existing file truncated or partially replaced. Restore overwritten content from version control or a backup.

The client uses runtime `fetch` without changing global network settings. Proxy handling depends on the host's HTTP dispatcher; SDK hosts must provide their own network setup. Pi-specific provider or WebSocket proxy routing is not a separate guarantee for this endpoint.

## 🚧 Limitations

- Use legacy `openai-codex` OAuth at the canonical ChatGPT backend, not a custom gateway or API key.
- Generation can finish before the server sends response headers, so a long wait for headers is possible.
- Cancelling closes owned HTTP work but cannot guarantee that remote generation stops or quota is refunded. Pi-owned OAuth refresh may finish after this extension stops waiting. A file saved before late cancellation remains on disk.
- Direct SDK `AgentSession.dispose()` omits the normal shutdown event in the tested runtime.
- Image validation is not a complete JPEG/WebP entropy decoder or a codec-security guarantee.
- Filesystem writes inherit native behavior. Device/pipe targets or stalled filesystems can block, and cancellation is best effort.
- Inline previews depend on terminal support and Pi image settings. Do not infer account cost from Pi's dollar totals.

See the [architecture](./docs/architecture.md) and [workflow diagrams](./docs/workflows.md) for a visual overview, the [protocol contract](./docs/protocol.md) for implementation evidence, and the [verification guide](./docs/verification.md) for remaining account and physical-terminal checks.

## 🔎 Keywords

Pi extension, Codex, image generation, ChatGPT OAuth, terminal UI, image assets.

## 📄 License

[MIT](./LICENSE) © narumiruna
