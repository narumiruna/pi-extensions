# Validate unitless SVG lengths without adding a temporary CSS unit

SVG presentation attributes can express lengths in user units. The CSS
grammar in `css-tree` 3.2.1 rejects `font-size: 12`, for example, even though
`font-size="12"` is valid SVG. [Illustrate](../../packages/pi-illustrate/src/svg-css.mjs)
checks a copy with `px` appended and writes the original value to the SVG.

Remove this conversion when the validator can check SVG user units directly.
In the [normalization tests](../../packages/pi-illustrate/test/svg-normalization.test.ts),
verify that unitless font sizes, corner radii, spacing and baseline shifts
survive unchanged, and that invalid lengths still fail.
