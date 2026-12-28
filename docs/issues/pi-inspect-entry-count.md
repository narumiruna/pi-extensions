# Use the read-only session count directly when Pi exposes it

Pi 1.12.0's `SessionManager` has a public `getEntryCount()` method, but
`ReadonlySessionManager` omits it. The [Inspector feed](../../packages/pi-inspect/src/feed.ts)
probes for that method to avoid copying idle history on each poll. Read-only
adapters that lack the method use `getEntries().length` instead.

Remove the type assertion when supported Pi types declare the method.
Keep the fallback until the read-only interface guarantees the method on
every supported adapter. Check both paths in the [reconciliation test](../../packages/pi-inspect/test/fifth-review.test.ts).
