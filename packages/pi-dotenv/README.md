# 🌱 pi-dotenv — Load an Explicit Environment File for Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-dotenv)](https://www.npmjs.com/package/@narumitw/pi-dotenv) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Load missing process environment variables from one explicitly selected dotenv file while Pi starts.

## ✨ Features

- Supply provider credentials in time for Pi's model availability refresh during normal CLI startup.
- Keep values exported by the launching shell.

## 📦 Install

Install the extension permanently:

```bash
pi install npm:@narumitw/pi-dotenv
```

Try it without installing permanently:

```bash
pi -e npm:@narumitw/pi-dotenv --env-file .env
```

From the repository root, try this package without a build:

```bash
pi -e ./packages/pi-dotenv --env-file .env
```

Pi extensions run with the Pi process's user permissions, so install only trusted packages.
The selected file may contain credentials that become available to Pi, every loaded extension, and inherited subprocesses.

## 🚀 Quick start

Create a dotenv file:

```dotenv
OPENAI_API_KEY=sk-example
PI_CACHE_RETENTION=long
```

Then start Pi after installing the extension:

```bash
pi --env-file .env --provider openai --model gpt-5.4
```

To override a file value for one launch:

```bash
OPENAI_API_KEY=from-shell pi --env-file .env
```

Use `--env-file=<path>` when a path begins with `-`. Write literal values rather than references such as `${OTHER_VARIABLE}`.
Restart Pi after changing a value: `/reload` does not replace variables already in the process.
Do not use `--help` or `--list-models` to validate the file. Pi can exit without reporting extension-load errors.

## ⏱️ Startup timing

These limits apply when the runtime passes `--env-file` to Pi unchanged.
Some Node.js versions process this option themselves before Pi starts; on those launches, Node's dotenv parser and earlier timing apply.
Use a pre-launch tool when behavior must be consistent across runtimes.

Terminal settings override the corresponding capability environment variables.
A startup selector may also initialize Pi's terminal capability cache before extensions load, so `PI_HYPERLINKS`, `PI_IMAGE_PROTOCOL`, and `PI_TRUE_COLOR` are not guaranteed to change an already initialized interface.

`PI_OFFLINE` is only partially effective because Pi captures its main offline mode and model-network state before extension discovery.
The following variables are too late to configure the current runtime correctly:

```text
PI_CODING_AGENT_DIR
PI_CODING_AGENT_SESSION_DIR
PI_PACKAGE_DIR
```

Set those variables before launching Pi instead.
For complete pre-launch dotenv behavior, use a launcher such as:

```bash
dotenvx run -f .env -- pi
```

`pi auth`, `pi install`, `pi remove`, `pi uninstall`, `pi update`, `pi list`, `pi config`, `--version`, and `--export` finish or branch before normal extension loading and cannot use this flag.

## 🔎 Keywords

Pi extension, Pi coding agent, dotenv, environment variables, provider credentials, API keys, startup configuration.

## 📄 License

MIT. See [`LICENSE`](./LICENSE).
