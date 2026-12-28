# Reconcile BTW's OpenCode header adapter with Pi's request pipeline

[Side requests](../../packages/pi-btw/src/side-thread.ts) supply a
routing `sessionId` even though Pi types it as optional: some provider
overrides require one. Each thread reuses its own ID, not the main
session's cache or affinity key. A one-off request gets a fresh ID.

BTW uses the main session ID only for OpenCode attribution. Its fallback
matches the canonical provider IDs, not the pre-authentication URL:
authentication may redirect a custom provider. The local merge lets
explicit values win on an exact-case match and leaves differently cased
keys intact. Do not copy unrelated default attribution settings.

Pi AI 1.12 exports `getOpenCodeSessionHeaders`, but it also matches by
host. Pi's model runtime can already supply a routing header before the
BTW transform, and merges names case-insensitively. Check the effective
headers, not only the options passed into the registry. Replace the
adapter when supported Pi APIs preserve separate routing and attribution
without overriding resolved credentials or exposing the main session ID
to a redirected custom provider. Exercise both registry and direct
completion paths in the [side-thread tests](../../packages/pi-btw/test/side-thread.test.ts).
