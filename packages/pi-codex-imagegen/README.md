# 🎨 pi-codex-imagegen

[![npm](https://img.shields.io/npm/v/@narumitw/pi-codex-imagegen)](https://www.npmjs.com/package/@narumitw/pi-codex-imagegen)
[![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Generate images from Pi through the Codex image endpoint, without starting Codex CLI, an agent, or its plugins.

> **Endpoint:** The request contract is confirmed against [OpenAI Codex source](./docs/protocol.md#source-mapping). This uses an internal ChatGPT endpoint, not the public OpenAI Images API. Real account access and transparent output have not been verified. The endpoint can change or reject third-party clients. See the [verification guide](./docs/verification.md) for the remaining live checks.

## ✨ Features

- Generate an image manually or let the model generate one as part of a coding task.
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

The prompt dialog cannot launch an external editor because Pi cannot abort the handoff when the dialog closes.

## 🛠️ Tools

Model access is **enabled by default**. For manual generation only, disable the tool in `/codex-imagegen` → Settings. Existing `toolEnabled: false` settings remain disabled.

Example `codex_imagegen` call:

```json
{
  "prompt": "A simple fox logo",
  "path": "assets/fox.png"
}
```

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

Generation sends the prompt and generation options to `https://chatgpt.com/backend-api/codex/images/generations`, not your conversation history or input files. Pi OAuth supplies the token and account header. Provider denials are not a reason to bypass policy.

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
