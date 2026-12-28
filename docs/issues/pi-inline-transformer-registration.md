# Recheck Inline's Markdown filtering and initial redraw on supported Pi versions

[Inline](../../packages/pi-inline/src/inline-markup-extension.ts) checks
`messageType` inside its transformer because Pi 1.5.0 predates the
`messageTypes` registration option introduced in 1.5.1. It also invalidates
the TUI on startup because restored messages can render before Inline starts.

Move the filter to registration only when all supported hosts honor the
option. Test that only user and assistant messages change, not thinking
blocks. Remove the initial invalidation only if restored links and badges
render correctly on session resume without a later input or resize.
See the [markup tests](../../packages/pi-inline/test/inline-markup.test.ts).
