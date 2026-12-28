# ADR: Resolve BTW shortcuts against the input Pi can dispatch

## Status

Accepted.

## Context

Different key names can match the same terminal input. Pi can negotiate Kitty
keyboard support after the dedicated TUI starts, changing which inputs match.
A hint based on the saved name alone can advertise an action that an earlier
handler consumes.

## Decision

Use Pi's `matchesKey` on representative inputs in the current mode. Probe
legacy control and Escape-prefixed bytes, including Alt+arrow aliases,
Backspace/Delete, Enter and Shift+Tab. Keypad, lock bits and shifted letters
do not require separate collision identities. Check enhanced physical and
logical symbols, but use alternate layout fields only for printable keys.
Pairing an arrow with a Latin base-layout key would create a false conflict.

Respect dispatch order. For example, the jump-to-latest hint uses `parseKey`
to identify shared legacy input and excludes earlier alternate-screen actions.
Submit hints account for actions the editor handles first. Even without an
autocomplete provider, reserve selection keys because exit also works inside
menus and reviews. Exact-range review keeps its fixed selection keys when
the editor is remapped.

Check the whole proposed binding set. Reject conflicting overrides together
and repeat because restoring defaults can expose new conflicts. Reject edits
that displace another effective key, except that an unconfigured import action
can choose a new fallback. Always allow reset so users can repair conflicts.

## Consequences

Hints and input handling share the same mode-dependent shortcut resolution.
The fullscreen listener checks warnings on the first dispatched input and
again on later inputs, so it uses the negotiated mode when available and
can report new conflicts after a mode change.

See [shortcut resolution](../../packages/pi-btw/src/keybindings.ts),
[collision and edit tests](../../packages/pi-btw/test/keybindings.test.ts)
and [fullscreen warning tests](../../packages/pi-btw/test/fullscreen-ui.test.ts).

## Exit dispatch

[Cancel the active component synchronously](../../packages/pi-btw/src/fullscreen-ui.ts)
and start restoring the parent without waiting for the component's promise.
Otherwise the side TUI can receive subsequent keys. Drain input before
stopping the terminal because `ProcessTerminal.stop()` discards its input
buffer. This matters during the Windows handoff. Pi has no public input
injection API, so do not replay bytes received together with the exit key.

Give synchronous cancellation and its promise continuations until the next
`setImmediate` callback to settle. Race the flow against that deadline so
a handler that ignores cancellation cannot block exit, and its later rejection
still has a handler.
