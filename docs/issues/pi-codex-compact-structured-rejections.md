# Use structured provider errors to detect OAuth rejections

The Codex adapter can discard the HTTP error code and type when it formats
an error. The OpenAI SDK can throw on a top-level server-sent `error` event
before Pi calls the stream observer. Missing either rejection can cause
retries of an unauthorized operation.

[Codex Compact](../../packages/pi-codex-compact/src/compaction-failure.ts)
inspects bounded HTTP failures and complete stream frames before conversion.
It also checks JSON in formatted errors. Only the exact code and type pair
identifies this rejection. Quoted diagnostics must not pause a route.

Remove each inspection path when the supported adapters expose both fields
through a public hook before retrying. Check HTTP errors, `error` and
`response.failed` against the [adapter tests](../../packages/pi-codex-compact/test/rejection-recovery.test.ts).
Verify that unrelated responses still pass through unchanged, cancellation
releases the reader and [error reporting](../../packages/pi-codex-compact/test/compaction-failure.test.ts)
redacts request credentials.
