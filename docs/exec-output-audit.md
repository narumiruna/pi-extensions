# Command output limits

Set a command-local byte limit for combined stdout and stderr. Allow more output for path inventories and structured replies than for one path or version. Do not treat overflow as a timeout or a complete reply.

Include direct calls, chained calls, injected executor types, and forwarding closures when auditing Pi exec usage. Exclude archived extensions, regular-expression and database calls, and separate non-Pi executors.

## Failure and lifecycle contract

- Check `truncated` before success, expected-nonzero fallbacks, timeout classification, or structured-data parsing.
  - Passive status and optional trace metadata omit incomplete data.
  - Command failures identify overflow without presenting partial command output as complete data.
- Preserve each operation's timeout, abort signal, spawn-error handling, session/generation guards, and cleanup.
- Keep UTF-8 chunk decoding and termination escalation in Pi for native exec calls.
  - Pi exec does not accept stdin. Keep the stdin-only sparse-checkout probe and environment-aware executors on their own process contracts.
- Do not use an incomplete pane identity, path, Git inventory, or JSON reply to start follow-up work.
- Inspect Git state before retrying an operation that can write. The operation can finish before its output exceeds the limit.
- For browser launch failures, use the private URL fallback without logging launcher output.

## Verification

See [the Pi exec integration tests](../test/pi-exec-output.test.ts) and the affected package tests.

Use `npm run check` and `npm test` for the repository gates. Representative command smokes can use read-only Git and GitHub queries. Native macOS Ghostty automation, Zellij placement, and host browser opening require their respective runtime environments; deterministic adapter and lifecycle tests cover their changed result handling without launching a user interface. Maintainers with those environments can run the existing platform smokes or launch commands to confirm normal operation and cleanup. Native platform execution remains unverified; package publication requires separate approval.
