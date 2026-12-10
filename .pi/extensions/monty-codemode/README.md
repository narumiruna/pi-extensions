# Monty Codemode

This experimental, project-local Pi extension runs one Python snippet per call. It registers only `monty-codemode` and does not require Pi's built-in `codemode`.

## Quick start

Use Node.js 22.18 or later and a platform supported by [Monty's JavaScript package](https://pydantic.dev/docs/monty/quickstart/javascript/).

Install the dependency from the repository root:

```sh
(cd .pi/extensions/monty-codemode && npm ci --ignore-scripts)
```

In a trusted Pi session in this repository, use `/reload`. Or start Pi with only the experimental tool enabled:

```sh
pi -ne -e .pi/extensions/monty-codemode/index.ts --tools monty-codemode
```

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

## Tool contract

- `code` is required. Supply Python source without Markdown fences. Monty supports a [subset of Python](https://pydantic.dev/docs/monty/limitations/).
- `input` is an optional JSON object. Python sees it as `data`, or an empty dict if omitted.
- The last expression supplies `result`. If there is no final expression, the result is `null`. Convert unsupported values such as tuples, sets, bytes, unsafe integers, and dicts with non-string keys before returning them.
- A failed execution returns `{ ok: false, error: { kind, message }, stdout, stderr }` and sets Pi's error flag. Error kinds are `syntax`, `runtime`, `limit`, `output`, and `internal`. Failed runs can include output captured before the error.
- Each call starts fresh. The extension does not give the script access to host files, network, shell, or other Pi tools.

The extension caps source at 20,000 characters, input at 64 KiB of JSON, printed output at 8 KiB including capture overhead, and the final result at 16 KiB of JSON. Monty gets a 1-second execution budget, a 2-second worker request deadline, and a 16 MiB sandbox memory budget. The script cannot increase these limits.

## Smoke test

With the repository's dev dependencies and the extension's dependency installed, run:

```sh
node --test .pi/extensions/monty-codemode/smoke.test.mjs
```

The test uses a scripted model and a temporary Pi directory. It needs no model credentials.
