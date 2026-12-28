# Check cancellation across Pi Sync dialogs before dropping raw input

Older Pi dialogs could return focus to the editor instead of the loader.
Pi 1.12.0 restores the previous dialog, but Sync also supports earlier
versions. The [operation listener](../../packages/pi-sync/src/ui/cancellable-operation.ts)
runs before Pi filters Kitty releases. It ignores releases, leaves ordinary
keys to the active dialog and handles Ctrl+C even when the loader lacks focus.

Remove the listener only when every supported host routes cancellation
during and after nested dialogs without intercepting their own bindings.
Verify [focus priority](../../packages/pi-sync/test/history-dialog-priority.test.ts),
[release packets](../../packages/pi-sync/test/history-terminal-input.test.ts)
and [cleanup and the commit boundary](../../packages/pi-sync/test/history-cancellation.test.ts).

The separate [secret input adapter](../../packages/pi-sync/src/ui/secret-input.ts)
keeps Ctrl+C active during unfinished paste. Remove it only if Kit can
enforce that policy with remapped keys. Verify that
[the masked prompt](../../packages/pi-sync/test/secret-input.test.ts)
closes without returning the draft.
