# Remove the Starship footer width fallback when native wrapping bounds every row

Pi TUI can keep a single grapheme wider than the viewport. [Starship](../../packages/pi-starship/src/pi-starship.ts)
truncates only the rows that still exceed the requested width after
`wrapTextWithAnsi`. Rewrapping the entire result can change ordinary
line breaks and ANSI state.

Remove the fallback only when native wrapping fits all supported widths.
Check wide clusters, styled text and hyperlinks and compare ordinary rows
byte for byte in the [footer tests](../../packages/pi-starship/test/footer-wrapping.test.ts).
