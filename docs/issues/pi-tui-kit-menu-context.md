# Check whether Kit can type the shared Pi UI without assertions

Kit and a consumer can resolve different compatible versions of Pi's
peer packages in one TypeScript project. [MenuContext](../../packages/pi-tui-kit/src/types.ts)
accepts the common context without requiring identical UI types. The
[menu runtime](../../packages/pi-tui-kit/src/runtime.ts) and other runners
assert the UI type locally. This must not give a lifecycle handler
command-only session methods.

Replace the assertions only after a shared UI type passes strict consumer
checks with separate compatible peer versions as well as one hoisted
version. Verify the [command and lifecycle cases](../../packages/pi-tui-kit/test/context-usage.ts),
including the negative checks, and run the TUI and RPC menu tests.
