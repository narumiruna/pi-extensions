# ADR: Verify native cursor markers before displaying image generation input

## Status

Accepted.

## Context

A pasted prompt or output path can contain terminal controls identical to
Pi's cursor markers. Trusting every marker lets draft text control the
terminal. Stripping every marker loses the native cursor. Changing the draft
would also change the submitted prompt or destination.

## Decision

Keep editing, wrapping, mouse handling and paste expansion in Pi's Editor
and Input. Sanitize only their rendered output. Use public focus and render
operations rather than reading private draft or cursor fields.

[Render both focus states](../../packages/pi-codex-imagegen/src/safe-input-render.ts)
at the same width and restore the original focus even on failure. Compare
the common prefix and suffix to find where removing one hardware marker
would restore the unfocused line. Adjacent copies can pass that test, so
require the marker immediately before Pi's fake cursor cell. This keeps the
search linear even for long runs of copied markers.

Sanitize the text and cell contents before rebuilding the cursor. Emit the
hardware marker only for focused input. If the native format no longer
matches, sanitize the whole line without restoring cursor controls.

## Consequences

Each display update needs two native renders. The extension depends on
focus changing only cursor metadata, but does not need to duplicate Pi's
editing state. The [input rendering tests](../../packages/pi-codex-imagegen/test/safe-input-render.test.ts)
check forged markers, native cursor position, unchanged submission and
focus restoration for both controls.

Let native Input handle output path submission with `tui.input.submit`,
not `tui.select.confirm`. This preserves editing and paste behavior when
the user remaps the two actions independently.
