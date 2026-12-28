# Recheck Kit's label fallbacks when Pi changes SelectList

Pi TUI 1.12.0's `SelectList` uses the raw value for an empty label. Kit
uses that field for payload IDs, which can contain terminal controls.
The [list adapter](../../packages/pi-tui-kit/src/components/rendering.ts)
supplies `(unnamed)` and checks the painted selected row for clipping
instead of duplicating Pi's column layout. See the [layout examples](../../packages/pi-tui-kit/docs/responsive-lists-uiux.md).

Remove the empty-label guard only if all supported hosts keep raw IDs out
of the display and provide a usable label. Replace the painted-row check
only if native layout exposes equivalent clipping information or shows
the full selected label without duplicating it. Verify [empty labels and
raw callbacks](../../packages/pi-tui-kit/test/responsive-lists.test.ts)
and [narrow, styled and wide-character rows](../../packages/pi-tui-kit/test/selector-presentation.test.ts).
