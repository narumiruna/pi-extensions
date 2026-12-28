# Revisit the Harness close check when Pi distinguishes observer end reasons

In Pi Durable 1.12.0 both synchronous observers end with `failed` even
on normal Session closure. The [adapter](../../packages/pi-otel/src/durable.ts)
checks `Harness.closed` instead of interpreting error text. This waits for
the close outcome, not for a submission or recovery.

Remove the extra check only when every supported version distinguishes
normal closure from Session failure at the observer. Verify normal close,
one notification for a failed Session, and cancellation while host storage
is still closing in the [closure tests](../../packages/pi-otel/test/durable-closure.test.ts).
