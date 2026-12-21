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

Notes keeps compact frames keyboard-only rather than risk opening a different
note. Sync shows the active row, or search if nothing matches, and translates
the mouse row back to the larger frame. At zero width it hides the one-cell
minimum Kit would render. [#2353](https://github.com/narumiruna/pi-extensions/issues/2353)
tracks both adaptations.

See the [Imagegen](../../packages/pi-codex-imagegen/test/settings-screen.test.ts),
[Illustrate](../../packages/pi-illustrate/test/settings-screen.test.ts),
[Sync](../../packages/pi-sync/test/flat-settings.test.ts) and
[questionnaire](../../packages/pi-tui-kit/test/questionnaire-editor.test.ts) tests.
