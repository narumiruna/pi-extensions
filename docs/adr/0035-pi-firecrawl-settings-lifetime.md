# ADR: Complete accepted Firecrawl settings changes across session replacement

## Status

Accepted.

## Context

A settings change affects user configuration, but only the current session
can update its tools and UI. Waiting for the screen to process feedback
before submitting the change can let replacement startup read old settings.

## Decision

[Submit each edit](../../packages/pi-firecrawl/src/settings-ui.ts) to the
[transaction queue](../../packages/pi-firecrawl/src/tool-selector.ts) when
accepted. Screen disposal releases UI ownership, including when the custom
host fails. Submitted writes still drain in order. Startup and shutdown wait
for the queue. A retired session can use saved settings to finish an edit
but cannot read or update the replacement runtime or send stale feedback.

Capability edits apply immediately. Capture active tools before registration:
an allowlist can activate direct tools despite `defaultActive: false`. Track
[ownership](../../packages/pi-firecrawl/src/lazy-tools.ts) by session manager
across API reloads. Pi cannot distinguish selecting an already owned name
again from carrying it over, so retain known ownership.

## Consequences

If saving fails in the current session, restore the previous registrations
and place owned names relative to surviving neighbors without reordering
unrelated tools. A registration can change before throwing, so invalidate
its cached exposure to force registration on rollback. After replacement,
restore only the uncommitted availability policy before startup reads it.
Mode changes persist independently and take effect on reload.

The [lifecycle tests](../../packages/pi-firecrawl/test/lifecycle-modes.test.ts)
cover failed writes and UI disposal. The [runtime tests](../../packages/pi-firecrawl/test/tool-modes-runtime.test.ts)
exercise allowlists and reload.
