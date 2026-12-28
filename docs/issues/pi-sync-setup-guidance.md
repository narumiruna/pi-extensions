# Use native Pi input hints when they distinguish defaults from examples

Pi 1.12.0 ignores the placeholder argument in its TUI and applies the
accent color to the whole input title. Sync puts
[defaults and examples](../../packages/pi-sync/src/ui/setup/text-input.ts)
in the title. The [setup name prompt](../../packages/pi-sync/src/ui/setup/setup-name-ui.ts)
uses one muted hint in the TUI and plain text in RPC.

Switch to native hints only when supported hosts keep the guidance visible
without duplicating it. Check [setup defaults](../../packages/pi-sync/test/setup-defaults.test.ts)
and [name input](../../packages/pi-sync/test/setup-name-ui.test.ts).
A blank submission can accept a default, never an example. Cancelling
must not accept either.
