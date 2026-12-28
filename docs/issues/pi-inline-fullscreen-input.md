# Replace Inline's stdin listener when Pi can forward fullscreen gestures

Pi's fullscreen viewport consumes mouse reports before extension input
listeners run. [Inline](../../packages/pi-inline/src/hover-preview.ts) observes
raw stdin alongside Pi for hover and copy gestures. It does not replace Pi's
handler, take focus or change terminal modes.

Switch to a host observer only when it sees movement, press, release and drag
before consumption. Verify hover without a pressed button, paste cancellation
and listener cleanup in the [preview tests](../../packages/pi-inline/test/inline-markup.test.ts)
and check [copy gestures](../../packages/pi-inline/test/code-block-copy.test.ts)
without interfering with native selection.
