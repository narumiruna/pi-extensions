# 🔎 pi-inspect — Pi session inspector

[![npm version](https://img.shields.io/npm/v/@narumitw/pi-inspect)](https://www.npmjs.com/package/@narumitw/pi-inspect)
[![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

A read-only browser view of the current Pi session, with consent-gated live context and tool-call observation.

> Opening the viewer exposes session prompts, code, paths, and tool output to your browser. Structured credential fields and Bearer tokens are redacted, but arbitrary secrets in prose cannot be reliably removed. Open the URL privately; do not share it, record it, or load the viewer in an untrusted browser profile. Nothing is uploaded, and detailed traces are kept only in memory after consent.

## ✨ Features

- Compare observed context with the history of a branch without switching Pi's active leaf.
- Trace live tool calls, including nested calls, and browse tool and skill catalogs.
- Review cache usage and estimated costs on the active branch.

## 📦 Install

Extensions run with Pi's permissions. Review the source before installing.

Install from npm:

```bash
pi install npm:@narumitw/pi-inspect
```

To install from a local checkout instead, run these commands from the repository root:

```bash
npm install
npm --workspace @narumitw/pi-inspect run build
pi install ./packages/pi-inspect
```

For one invocation without saving an installation:

```bash
pi -e ./packages/pi-inspect
```

Rebuild the package after source changes. If a build fails, rebuild before loading it: the browser assets and runtime are not updated as a single transaction.

Pi's Git installation omits development dependencies. The frontend build dependencies must remain production dependencies so a fresh Git checkout can build the browser assets.

The old project-local extension is removed. Replace explicit `.pi/extensions/inspect/index.ts` references with `packages/pi-inspect/src/index.ts`, or load the package directory. Reload an existing session after updating its installation.

## 🚀 Quick start

In Pi's interactive TUI, run `/inspect` and accept the sensitive-data warning. The command opens your default browser; if opening fails, Pi shows a private URL instead.

- In **Context**, distinguish observed model input from a session-derived fallback. In **Session**, choose **View branch context** to reconstruct a historical view, not a captured request.
- Use **Tools**, **MCP Servers**, and **Skills** for discovery, not as evidence of what a past request included.
- In **Cache**, select a trend point to inspect the corresponding event. Unknown usage is not zero. Costs and re-billed tokens are estimates, not billing or proof of prefix reuse. See the [cache history contract](./docs/cache-history.md).

Use `/inspect stop` when finished. Closing the browser tab alone does not stop the server or collection.

For frequent use, `/inspect` opens the viewer directly rather than through a manager menu. `/session-inspector` and `/session-inspector stop` remain compatibility aliases.

## 🔒 Security and privacy

Keep the loopback port private. The viewer shell and assets are publicly readable on that port, and tokens cannot protect you from a malicious process running as your local user.

Stopping the viewer revokes the URL but cannot erase data the browser has already received. Close the tab to release that view. If browser storage is blocked and reloading loses access, reopen the viewer from Pi.

See the bundled [viewer reference](./docs/viewer.md) for detailed bounds, connection behavior and security controls.

## 🚧 Limitations

Observed context and provider payloads are not guaranteed to be the final transport inputs. Session ancestry and live execution parentage are separate.

An MCP registration or namespace does not prove a connection, authentication status, or tool ownership. The startup skill catalog does not establish current file availability.

## Development verification

Run from the repository root:

```bash
npm --workspace @narumitw/pi-inspect run build
npm --workspace @narumitw/pi-inspect run typecheck
npm --workspace @narumitw/pi-inspect test
npm exec --workspace @narumitw/pi-inspect -- playwright install chromium
npm --workspace @narumitw/pi-inspect run test:browser
npm --workspace @narumitw/pi-inspect run smoke
npm --workspace @narumitw/pi-inspect run smoke:git-install
npm run package:pack -- inspect
npm run check
npm test
```

[Historical verification](./docs/VERIFICATION.md) and [review evidence](./docs/REVIEW.md) retain earlier implementation audits; their old project-local paths describe that earlier revision.

## 🔎 Keywords

Pi, session inspector, context composition, tool calls, codemode, read-only browser viewer, privacy.

## 📄 License

[MIT](./LICENSE).
