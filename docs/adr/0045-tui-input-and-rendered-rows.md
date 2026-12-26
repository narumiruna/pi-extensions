# ADR: Match TUI input to the controls and rows the user can reach

## Status

Accepted.

## Context

A configured binding can be intercepted by the host, an editor or an earlier
handler. A short terminal can omit rows. Even with the same terminal size,
an asynchronous update can move a button between press and click.

## Decision

Check proposed hints against Pi's live matcher in dispatch order. The
[Files picker](../../packages/pi-files/src/scope/picker-keys.ts) and
[Firecrawl settings](../../packages/pi-firecrawl/src/settings-key-hints.ts)
probe familiar inputs to find the first reachable key. Try CSI-u and
modifyOtherKeys only in supported modes. Give editing and submission
priority over marking or changing views. Other keys can still work through
native dispatch; do not advertise an unverified binding.

Omit the native settings footer when the wrapper cannot guarantee the same
bindings. Pi TUI 1.10.0 reads global confirm and cancel keys, not necessarily
the dialog's keys. Keep native navigation and editing. Subagents advertises
its own Ctrl+C close action. [#2352](https://github.com/narumiruna/pi-extensions/issues/2352)
tracks the version and remapping checks.

Keep Kit's [settings adapter](../../packages/pi-tui-kit/src/components/index.ts)
for screens such as Sync. Native cursor selection alone does not supply
disabled rows, search focus, injected bindings or asynchronous save and
rollback. The adapter owns selection and search; the frame maps displayed
rows to source rows without interpreting their styling.

Route pointer input through the last displayed layout. Pi can send release
and a synthesized click before another render. Keep the press target through
that sequence, or cancel it when the layout changes. In Files, a press that
set the caret must not activate a button that moved under the pointer.
Likewise, keep a fragmented paste with its original editor. In Kit's
questionnaire, send releases back to the editor that received the press;
a selector's opening key must not type into the new editor.

## Consequences

The [Notes picker](../../packages/pi-notes/test/note-picker.test.ts) uses
`renderBoundedFrameLayout().contentRows` for full and compact frames. It
maps visible rows through the current list offset, not the displayed label.
While a note is pressed, a selection-only redraw keeps the same compact
window so the note stays under the pointer. A press outside a note cannot
open one. If the raw path under a click no longer matches the pressed
path, the picker ignores the click.

Sync uses the Kit settings menu at six or more terminal rows. Below six,
the menu can retain the no-match message instead of the editable search
field. Sync renders the six-row layout and keeps the selected setting, or
search if nothing matches. It maps that slice back to the rendered menu
with `createFramedSettingsMouseRouter`. Zero width clears all targets.

A frame map alone cannot identify a press across renders. At six rows,
a press on search can land on a setting after shrinking to four rows.
Kit's [menu list router](../../packages/pi-tui-kit/src/components/list-mouse.ts)
distinguishes a standalone click from a press on search or a passive row.
A selection-driven redraw keeps the pressed item. A resize, invalidation,
keyboard input or wheel selection cancels the pending click. Even a click
outside the list consumes the previous press.

Sync also guards the outer slice. It supports Kit 0.80.1, and the framed
settings router can synthesize a press for a standalone click after its
layout is cleared. A forwarded wheel event also clears the router’s press,
even at a scroll boundary. Sync cancels the pending click but keeps the
row map so it can route further wheel events before the next render.
See [#2353](https://github.com/narumiruna/pi-extensions/issues/2353).

See the [Imagegen](../../packages/pi-codex-imagegen/test/settings-screen.test.ts),
[Illustrate](../../packages/pi-illustrate/test/settings-screen.test.ts),
[Sync](../../packages/pi-sync/test/flat-settings.test.ts) and
[questionnaire](../../packages/pi-tui-kit/test/questionnaire-editor.test.ts) tests.
