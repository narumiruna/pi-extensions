# 🧮 Pi Monty Codemode

[![npm: not published](https://img.shields.io/badge/npm-not%20published-lightgrey)](../../README.md#-releases) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Run a short Python snippet from Pi in an experimental Monty sandbox.

## ✨ Features

- Provides one tool, `monty-codemode`, without enabling Pi's built-in `codemode`.
- Accepts optional JSON data and returns the final expression with separate stdout and stderr.
- Starts a fresh Python session for each call and applies fixed resource limits.

## 📦 Install

Use Node.js 22.18 or later and a platform supported by [Monty's JavaScript package](https://pydantic.dev/docs/monty/quickstart/javascript/). The package is private and not available from the npm registry.

From the repository root, install the workspace dependencies and start Pi with only this extension and tool enabled:

```sh
npm ci
pi -ne -e ./packages/pi-monty-codemode --tools monty-codemode
```

The old `.pi/extensions/monty-codemode/` entrypoint is no longer discovered by `/reload`. Start Pi with the package directory instead. Do not load the old copy and the package together.

Pi extensions run with the Pi process's user permissions. Load only trusted packages.

## 🚀 Quick start

Ask Pi to use `monty-codemode` to count and sum the prices `[100, 250, 50]`. An example tool call is:

```json
{
  "code": "print(len(data['prices']))\nsum(data['prices'])",
  "input": { "prices": [100, 250, 50] }
}
```

The result is:

```json
{ "ok": true, "result": 400, "stdout": "3\n", "stderr": "" }
```

## 🛠️ Tools

- `monty-codemode` accepts raw Python source in `code`. The optional `input` JSON object is available as `data`; it defaults to an empty dict.
- The last expression supplies `result`, or `null` if there is no final expression. Convert unsupported values such as tuples, sets, bytes, unsafe integers, and dicts with non-string keys before returning them. Use `str()` to return a large integer exactly.
- A failed execution returns `{ ok: false, error: { kind, message }, stdout, stderr }` and sets Pi's error flag. It can include output captured before the error.

## 🔒 Security and privacy

The extension does not give the Python snippet access to host files, network, shell, or other Pi tools. Variables from one call are not available in the next.

## 🚧 Limitations

Monty runs a [subset of Python](https://pydantic.dev/docs/monty/limitations/). The extension caps source at 20,000 characters, input at 64 KiB of JSON, printed output at 8 KiB including capture overhead, and the final result at 16 KiB of JSON. Monty gets a 1-second execution budget, a 2-second worker request deadline, and a 16 MiB sandbox memory budget.

## 🗂️ Package layout

- `src/` contains the Pi entrypoint and tool. The package loads the TypeScript source without a build step.
- `test/` contains the Pi runtime smoke test, which uses a scripted model with no credentials.

## 🔎 Keywords

Pi extension, Monty, Python, sandbox, structured output.

## 📄 License

MIT. See [LICENSE](./LICENSE).
