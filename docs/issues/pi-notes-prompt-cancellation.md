# Replace the Notes prompt cancellation workaround when Pi can stop preflight

In Pi 1.12.0, `AgentSession.prompt` calls `checkAuth` without forwarding
a cancellation signal. Closing Notes during a stalled check can block
teardown. The [child session](../../packages/pi-notes/src/child-session.ts)
passes its lifetime signal through a runtime proxy and stops waiting on
abort. The [workspace](../../packages/pi-notes/src/workspace.ts) also skips
an unresolved preflight task during teardown, not the rest of its cleanup.

Remove these guards only when supported Pi versions let the caller cancel
preflight and settle the prompt even if the auth provider ignores abort.
Verify that [child authentication](../../packages/pi-notes/test/child-session.test.ts)
and [workspace shutdown](../../packages/pi-notes/test/workspace.test.ts)
finish without starting a late prompt or abandoning other pending work.
