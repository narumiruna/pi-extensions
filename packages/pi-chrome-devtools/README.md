# 🌐 pi-chrome-devtools — Inspect and Control Chrome from Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-chrome-devtools)](https://www.npmjs.com/package/@narumitw/pi-chrome-devtools) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Debug and validate web pages from Pi through the Chrome DevTools Protocol (CDP), without an MCP server.
The design is inspired by [`chrome-devtools-mcp`](https://github.com/ChromeDevTools/chrome-devtools-mcp), but compatibility is not guaranteed.

## ✨ Features

- Verify DOM state after code changes and capture screenshots for visual inspection.
- Work with an existing browser or isolate a test in a managed browser.
- Try experimental [WebMCP](#experimental-webmcp) with page-provided tools.

## 📦 Install

Install persistently:

```bash
pi install npm:@narumitw/pi-chrome-devtools
```

Run once from npm:

```bash
pi -e npm:@narumitw/pi-chrome-devtools
```

Build and run a local checkout from the repository root:

```bash
npm --workspace @narumitw/pi-chrome-devtools run build
pi -e ./packages/pi-chrome-devtools
```

Pi extensions run with your user permissions.
Review third-party extension source before installing it.

## 🚀 Quick start

If `codemode` is not already active, enable it in Pi's `settings.json`:

```json
{ "defaultTools": ["+codemode"] }
```

Start Pi and ask the agent to inspect a browser page. Codemode can discover `chrome_devtools_*` with `searchTools`, inspect schemas with `describeTool`, and call them through `tools`.
A CLI `--tools` list is an allowlist for extension tools too; prefer the additive `defaultTools` setting above.
Run `/chrome-devtools` to review browser status, settings, and available tools.

## 🌐 Browser setup

The default automatic launch uses a nonzero port to avoid Chrome's port-`0` automation signal. This does not guarantee access to bot-protected sites.
Use `/chrome-devtools` → **Browser settings** to change the endpoint, auto-launch policy, or executable.

Read the [browser setup reference](./docs/browser-setup.md) for endpoint requirements, executable discovery, unpacked extensions, manual launch, and deprecated environment overrides.

> [!WARNING]
> Unpacked extensions execute privileged browser code; load only trusted code.
> They require an extension-owned Chrome for Testing or Chromium process.
> Trusted project settings may replace only the extension-path list, not machine-owned connection settings.

### Experimental WebMCP

> [!WARNING]
> WebMCP is experimental, disabled by default, and subject to Chrome protocol changes.
> Page tools use the visible page's current authentication and require confirmation on every call.

Enable `webmcp.enabled` only in user settings, then choose which gateway tools are available through `/chrome-devtools tools`.
Project settings cannot enable WebMCP or weaken confirmation.
See [WebMCP setup and troubleshooting](./docs/browser-setup.md#experimental-webmcp) for compatible Chrome builds, browser flags, schema limits, and stale-page recovery.

### Tool exposure

To use `lazy` or `direct` instead of codemode, choose **Browser settings → Tool mode** and run `/reload`.

On models without native deferred tools, lazy mode exposes all allowed tools together to avoid invalidating the prompt cache. It stays eager after a model switch to avoid removing tool definitions mid-session.

### Screenshot files

Pass `savePath` to keep a screenshot in the project instead of a temporary file:

```js
chrome_devtools_screenshot({
  fullPage: true,
  savePath: "artifacts/homepage.png",
});
```

Choose a path under the working directory or OS temporary directory. Avoid symlinks and `..` segments. Existing regular files are replaced.
If the model cannot inspect the inline image, ask it to read the saved path, for example `read({ path: "artifacts/homepage.png" })`.

## ⚙️ Settings

In `/chrome-devtools`, select **Apply tool changes** to confirm availability changes. **Browser settings** save immediately; closing the menu does not undo them.

For manual configuration, edit `${PI_CODING_AGENT_DIR:-~/.pi/agent}/pi-chrome-devtools.json` and run `/reload`. Reload after changing unpacked extensions too.

For example, attach to a user-started browser without launching another:

```json
{
  "browser": {
    "endpoint": "http://127.0.0.1:9222",
    "autoLaunch": false
  }
}
```

### Upgrading

If you used the previous loader, save `"toolMode": "lazy"` and reload to restore that behavior. Otherwise, older settings without a mode use codemode. The first reload can change the model-visible tools: Pi does not report who activated them, so the extension treats an active legacy loader and its accompanying Chrome tools as a group when their origin is unknown.

Rename the deprecated `pi-chrome-devtools-settings.json` to `pi-chrome-devtools.json` unless the new file already exists. The new file takes precedence. Support for the old name will end in a future major release.

## 🔒 Security and privacy

A CDP connection can inspect and change browser content, execute JavaScript, and access the selected browser profile's authenticated pages.
Connect only to trusted endpoints and profiles.

The extension never closes an external browser.
It closes only managed browser processes that it started and removes their temporary profiles on a best-effort basis.

## 🔎 Keywords

Pi extension, Pi coding agent, Chrome DevTools Protocol, CDP, WebMCP, browser automation, web debugging, JavaScript evaluation, screenshot automation, AI coding agent tools.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
