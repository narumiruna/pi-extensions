# Replace BTW's private split layout with a public Pi workspace

Pi has no public API for mounting the main layout beside an extension
and selecting its active viewport. [BTW](../../packages/pi-btw/docs/core-alignment.md#retained-btw-runtime-deviation)
borrows the mounted `layoutRoot` so Pi constrains its own transcript and
dock. It reads `currentLayout.primaryScrollView` after layout: a children
walk cannot determine native visibility, zero-width allocations or nested
scroll order. It temporarily changes `ScrollView.primary` and the active
viewport and restores both on exit. `HStack` has no percentage basis, so
BTW recalculates pane widths before each layout and collapses to the side
pane on narrow terminals.

Retire these accesses when supported Pi versions can compose a live main
surface, size both panes and route search, prompt jumps and scrolling
through a public handle. Test both pane orders, resizing, hidden and
nested viewports and restoration after cancellation.

The isolated renderer also uses a local shell-free URL launcher because
Pi does not export its browser opener. Use a host callback when available.
Verify that late clipboard results cannot start flash timers or redraw
after handoff. On quit the renderer can stop before `session_shutdown`;
do not restart it. On other transitions finish restoration while Pi still
allows the old context, before UI reset. See the [lifecycle tests](../../packages/pi-btw/test/btw-lifecycle.test.ts).
