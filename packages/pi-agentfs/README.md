# 🗄️ pi-agentfs — AgentFS Workspaces for Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-agentfs)](https://www.npmjs.com/package/@narumitw/pi-agentfs) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Use Pi AgentFS when a trusted service selects a virtual file workspace for a session.

**This is not an operating-system sandbox.** Extensions run with all permissions of the Pi process.
The service must authorize database access and control other tools, resources, attachments, and conversation history.

## ✨ Features

- Share persistent files between `read`, `write`, `edit`, and a restricted `just-bash` shell.
- Select the database at CLI/RPC startup or through the SDK.

## 📦 Install

Check [package.json](./package.json) for the Node.js minimum and runtime dependencies.

Install from npm or try it for one session:

```bash
pi install npm:@narumitw/pi-agentfs
pi -e npm:@narumitw/pi-agentfs
```

From a local repository checkout:

```bash
npm install
npm run build
pi --no-extensions -e ./packages/pi-agentfs
```

Run the root build before local extension loading or the SDK example. Install only trusted code.

## 🚀 Quick start

Have the operator create and secure `/srv/agentfs` first, then authorize `/srv/agentfs/alice.db` for this session.

For a local checkout, start Pi with only this extension and the four workspace tools:

```bash
pi --no-extensions -e ./packages/pi-agentfs \
  --no-skills --no-prompt-templates --no-themes --no-context-files --no-approve \
  --no-session --tools read,write,edit,bash \
  --agentfs-path /srv/agentfs/alice.db
```

Ask Pi to write `hello` to `/notes/hello.txt`, then read it with `read` or `bash` using `cat /notes/hello.txt`.

This CLI example limits common discovery paths, not all host access.
In particular, Pi can still load personal system-prompt files and credentials; `--no-context-files` does not disable `SYSTEM.md` or `APPEND_SYSTEM.md`.
Use controlled service configuration as described in [Integration](./docs/integration.md), not this command as a multi-user security boundary.

## Workspace startup

At CLI or RPC startup, omitting `--agentfs-path` leaves ordinary Pi tools with host access. If workspace initialization fails, the requested tools do not fall back to host tools.

For SDK sessions, pass the approved path to `createAgentfsExtension({ path })`.
SDK callers must check loader errors, `onError`, and `await extension.ready(session.sessionManager)` after `bindExtensions()` before admitting requests.
See [SDK startup and shutdown](./docs/integration.md#sdk-startup-and-shutdown) and the runnable [service example](./examples/service.ts).

## 🔒 Security and privacy

Only the trusted operator or service supplies the host database path.
Database authorization, host directory permissions, backups, encryption, retention, and user-to-workspace mapping belong to the service.
AgentFS files persist in the selected database; Pi conversation history is separate and is not automatically stored there.

Use the model-facing `bash` tool instead of `!` or `!!`.
Do not expose SDK `session.executeBash()` to untrusted requests: that direct API bypasses the `user_bash` hook and can execute on the host.
Other extensions, MCP tools, native file/search tools, host attachments, and session import/export routes can also bypass the four-tool interface.

Review dependency advisories and deployment controls before production use; a command allowlist is not a security audit of every installed dependency.
See [Dependency security](./docs/dependency-security.md) for repository dependency overrides and their scope.

## 🚧 Limitations

`bash` is a limited interpreter, not GNU Bash or a Linux environment. See the [shell contract and bounds](./docs/integration.md#shell-contract-and-bounds).

Use one owner per database; simultaneous same-database sessions and cross-process access are not supported.
Cancellation and failure do not roll back file changes that already completed.

Real service deployment and end-to-end multi-user isolation remain unverified.
The [service handoff](./docs/integration.md#deployment-and-publication-handoff) lists the remaining responsibilities.

## 🔎 Keywords

Pi extension, AgentFS, virtual filesystem, workspace, just-bash, SDK integration.

## 📄 License

[MIT](./LICENSE).
