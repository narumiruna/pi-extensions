# ADR: Show only reachable Notes shortcuts

## Status

Accepted.

## Context

Pi lets users remap keys. A picker can advertise an action that never runs
if a cancel handler, navigation, or the focused editor consumes its input
first. Printable search input must remain editable.

## Decision

Resolve hints in the same order as the picker's non-paste handlers. Account
for configured Pi Input actions before treating a key as printable. Choose a
delete binding only after earlier handlers and search have claimed their keys.
Keep the picker's existing key grammar and protocol lookup spelling: it does
not admit a literal plus key even though Kit accepts it.

Let focused editor commands and unconditional newline aliases take precedence
over workspace shortcuts. Tab changes panes unless another focused editor
action owns that input. The template editor has no autocomplete provider, so
autocomplete-only selection bindings do not take priority there.

## Consequences

An action can have a different hint or no hint after remapping. Recheck the
order when Pi changes editor dispatch. See the [picker](../../packages/pi-notes/test/note-picker.test.ts),
[workspace](../../packages/pi-notes/test/workspace.test.ts) and
[template editor](../../packages/pi-notes/test/template-editor.test.ts) tests.
