# Use session-scoped Pi actions for account selection and model refresh

Pi exposes a read-only `ctx.sessionManager` and no session-scoped
`setModel`. The factory's `pi.appendEntry()` and `pi.setModel()` can
target a different runner when two sessions share an extension.

[Accounts](../../packages/pi-accounts/src/accounts.ts) therefore writes
through the concrete session manager. [Runtime auth](../../packages/pi-accounts/src/runtime-auth.ts)
replaces the selected model definition in place after a catalog refresh.
Both depend on runtime objects that Pi could make read-only.

Replace each workaround when all supported Pi versions expose an action
bound to the target session. Verify with two concurrent sessions that an
activation persists only in its owner's history and a Radius refresh
updates only that owner's endpoint. Check selection restoration after
reopening the session and failure handling when an append fails.
