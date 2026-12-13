# 🧮 Pi Monty

[![npm: not published](https://img.shields.io/badge/npm-not%20published-lightgrey)](../../README.md#-releases) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Run a short Python snippet from Pi in an experimental Monty sandbox.

## ✨ Features

- Use `monty-codemode` for calculations and data transformations on JSON input.
- Run each snippet in a fresh Python session.

## 📦 Install

Check the [Node.js requirement](./package.json) and use a platform supported by [Monty's JavaScript package](https://pydantic.dev/docs/monty/quickstart/javascript/). The package is not available from the npm registry.

From the repository root, install the workspace dependencies and start Pi with only this extension and tool enabled:

```sh
npm ci
npm exec -- pi -ne -e ./packages/pi-monty --tools monty-codemode
```

Pi extensions run with the Pi process's user permissions. Load only trusted packages.

## 🚀 Quick start

Ask Pi to use `monty-codemode` to count and sum the prices `[100, 250, 50]`. An example tool call is:

```json
{
  "code": "print(len(data['prices']))\nsum(data['prices'])",
  "input": { "prices": [100, 250, 50] }
}
```

Return a JSON-compatible value. Use `str()` to return a large integer exactly.

## 🔒 Security and privacy

The extension does not give the Python snippet access to host files, network, shell, or other Pi tools. Monty runs a [subset of Python](https://pydantic.dev/docs/monty/limitations/).

## 🔎 Keywords

Pi extension, Monty, Python, sandbox, structured output.

## 📄 License

MIT. See [LICENSE](./LICENSE).
