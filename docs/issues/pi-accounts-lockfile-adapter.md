# Retire the Bun filesystem adapter when lock probes are safe

`proper-lockfile` stores its modification-time precision in a
non-configurable symbol on the supplied filesystem object. A Bun loader
proxy can return a different value on the next probe and crash standalone
Pi. [Storage](../../packages/pi-accounts/src/storage.ts) passes one stable
plain object to both lock APIs instead.

Remove the adapter only when supported Bun and `proper-lockfile` versions
no longer encounter that proxy conflict. Exercise repeated synchronous
and asynchronous lock and release cycles against a temporary credential
file in standalone Pi. The [legacy proxy regression test](../../deprecated/pi-codex-accounts/test/codex-accounts-storage.test.ts)
models the failure.
