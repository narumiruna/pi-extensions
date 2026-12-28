# Remove BTW's minimum editor width when native wrapping handles wide text

With no horizontal padding, Pi reserves a cursor cell. A native editor
with one remaining text cell cannot wrap a two-cell grapheme reliably.
[The composer](../../packages/pi-btw/src/transcript-pager.ts) measures at
least three columns and clips only the display. A narrow dock still needs
a visible, usable cursor even when the grapheme cannot fit.

Remove this adjustment once supported Pi editors can render CJK text,
emoji and the cursor at widths one and two without recursion or overflow.
Run the [dock size matrix](../../packages/pi-btw/test/transcript-pager-native.test.ts)
in both render modes. For the regular layout, account for the spacer
above the component and two footer rows below it.
