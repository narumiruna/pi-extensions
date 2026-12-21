# ADR: Match TUI input to the controls the user can reach

## Status

Accepted. Consolidates ADRs 0029 (BTW), 0043 (Notes) and 0045 (TUI input and rendered rows).

## Context and Problem Statement

Two key names can produce the same terminal input. A shortcut shown in a
picker may never run because the host, an editor or an earlier handler
consumes that input. A similar mismatch occurs when a short terminal hides
rows or an asynchronous update moves a button between press and click.

## Decision Drivers

- Preserve typing, search and native editor commands after key remapping.
- Account for keyboard protocols negotiated after the TUI starts.
- Keep a press or a fragmented paste with its original target across updates.

## Considered Options

- **Show configured keys or the native settings footer.** Neither confirms
  which handler receives the input. Pi TUI 1.10.0 reads global confirm and
  cancel keys, which can differ from the dialog's bindings.
- **Check dispatch order and use the last displayed layout.** This can omit
  working shortcuts, but avoids promising an action the user cannot invoke
  or activating a control the user did not press.

## Decision Outcome

Show a shortcut only if Pi's current matcher and the screen's handler order
confirm that the key reaches the action. A key can still work through native
dispatch without a hint.

Route pointer input through the last displayed layout. Keep the press target
through release and a synthesized click, which can both arrive before the
next render. Cancel the gesture if the layout changes.

### BTW

[Resolve shortcuts](../../packages/pi-btw/src/keybindings.ts) with `matchesKey`.
Probe legacy control and Escape-prefixed input, including Alt+arrow aliases,
Backspace/Delete, Enter and Shift+Tab. Keypad variants, lock bits and shifted
letters need no separate collision identities. Check enhanced physical and
logical symbols, but use alternate layout fields only for printable keys.
Pairing an arrow with a Latin base-layout key would create a false conflict.

For jump-to-latest, use `parseKey` to identify shared legacy input and exclude
earlier alternate-screen actions. Give editor actions priority over submit
hints. Reserve selection keys even without autocomplete because exit also
works inside menus and reviews. Exact-range review keeps its fixed selection
keys when the editor is remapped.

Check the whole proposed binding set. Reject conflicting overrides together
and repeat until restoring defaults exposes no new conflicts. Reject edits
that displace another effective key, except when an unconfigured import can
choose a new fallback. Always allow reset. Check warnings on the first and
subsequent fullscreen inputs so a change in keyboard mode can reveal a conflict.

### Notes

Resolve picker hints in non-paste handler order. Check configured Pi Input
actions before treating a key as printable. Choose a delete binding only
after earlier handlers and search have claimed their keys. Preserve the
picker's key grammar and protocol spelling: unlike Kit, it rejects a literal
plus key.

Focused editor commands and unconditional newline aliases take priority over
workspace shortcuts. Tab changes panes unless the editor claims it. The
template editor has no autocomplete provider, so it does not reserve keys
used only for autocomplete selection.

### Files and Firecrawl

The [Files picker](../../packages/pi-files/src/scope/picker-keys.ts) and
[Firecrawl settings](../../packages/pi-firecrawl/src/settings-key-hints.ts)
probe representative inputs for the first reachable key. Try CSI-u and
modifyOtherKeys only in supported modes. In Files, give editing and submission
priority over marking or changing views. A press that sets the caret must
not activate a button that later moves under the pointer.

### Settings and questionnaires

Omit the native settings footer when the wrapper cannot guarantee its
bindings. Keep native navigation and editing. Subagents shows its own Ctrl+C
close action.

Keep Kit's [settings adapter](../../packages/pi-tui-kit/src/components/index.ts)
for screens such as Sync. Native cursor selection alone lacks disabled rows,
search focus, injected bindings and asynchronous save and rollback. The
adapter owns selection and search. The frame maps displayed rows to source
rows without interpreting their styling.

Keep fragmented pastes with the original editor. In Kit's questionnaire,
route releases to the editor that received the press. When a selector opens
an editor, do not insert the opening key as text.

### Consequences

Remapping can change or remove a hint. Recheck precedence when Pi changes
editor dispatch. Notes keeps compact frames keyboard-only to avoid opening
the wrong note. Sync shows the active row, or search if nothing matches,
and maps mouse rows back to the full frame. At zero width, Sync hides the
one-cell minimum Kit would render.

### Confirmation

- Check collisions, resets and protocol changes with the BTW
  [keybinding](../../packages/pi-btw/test/keybindings.test.ts) and
  [fullscreen](../../packages/pi-btw/test/fullscreen-ui.test.ts) tests.
- Check input priority in the Notes [picker](../../packages/pi-notes/test/note-picker.test.ts),
  [workspace](../../packages/pi-notes/test/workspace.test.ts) and
  [template editor](../../packages/pi-notes/test/template-editor.test.ts).
- Compare hints with actual dispatch in [Files](../../packages/pi-files/test/picker.test.ts)
  and [Firecrawl](../../packages/pi-firecrawl/test/ui-feedback.test.ts).
- Check remapped settings controls, clipped rows, mouse events and paste
  handling in [Imagegen](../../packages/pi-codex-imagegen/test/settings-screen.test.ts),
  [Illustrate](../../packages/pi-illustrate/test/settings-screen.test.ts),
  [Sync](../../packages/pi-sync/test/flat-settings.test.ts) and the
  [Kit questionnaire](../../packages/pi-tui-kit/test/questionnaire-editor.test.ts).

## More Information

[#2352](https://github.com/narumiruna/pi-extensions/issues/2352) tracks
native settings hints and remapping. [#2353](https://github.com/narumiruna/pi-extensions/issues/2353)
tracks compact pointer routing in Notes and Sync.
