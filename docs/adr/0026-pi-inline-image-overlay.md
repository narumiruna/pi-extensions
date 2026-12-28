# ADR: Place Kitty previews in Pi's overlay grid

## Status

Accepted.

## Context

Pi redraws terminal cells, but Kitty can display a PNG whose pixel dimensions
do not fill a whole number of cells. Rounding the image up to the cell grid
can change its size. Drawing outside Pi's overlay would leave Pi without the
bounds it needs to clear the preview.

## Decision

In [image preparation](../../packages/pi-inline/src/image-preview.ts), use
Pi's image renderer to register the occupied cells for redraw and cleanup.
Remove the Kitty row and column sizing parameters so the terminal displays
the thumbnail at its actual pixel size.

Choose one column for both [overlay placement](../../packages/pi-inline/src/hover-preview.ts)
and image rendering. Keep it fixed while the pointer moves along the same
link. Clear the covered cells, move to that absolute column, upload the
image, then move past it for padding and trailing text. Use the horizontal
cursor command `CSI G`, which Pi preserves when it combines the overlay
with the screen.

Transfer the thumbnail worker's input buffer only if the image occupies
the full allocation. Transferring a slice would detach the buffer from
other views.

Show previews on pointer motion without a pressed button (SGR 35), not
during a drag. Recheck the link in a microtask because Pi updates the
screen buffer after the widget renders.

## Consequences

The overlay needs one spare column so its right edge does not clip the
upload and cursor commands. The [fullscreen tests](../../packages/pi-inline/test/inline-markup.test.ts)
check the overlay bounds, PNG dimensions, surrounding text, and cleanup.
