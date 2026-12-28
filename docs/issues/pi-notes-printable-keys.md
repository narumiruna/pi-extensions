# Use Pi TUI's shared printable key decoder in Notes when supported

The [picker](../../packages/pi-notes/src/note-picker.ts) and [workspace](../../packages/pi-notes/src/workspace.ts)
pair Pi's Kitty decoder with local xterm `modifyOtherKeys` handling.
Pi TUI 1.12.0 exports `decodePrintableKey` at the package root and uses it
in both Input and Editor. Notes declares a wildcard peer dependency, so
the installed version alone does not establish that the export is available.

Remove the local decoders once all supported hosts expose an equivalent
decoder. Verify shifted punctuation, uppercase letters and modifier shortcuts
in the [picker](../../packages/pi-notes/test/note-picker.test.ts) and
[workspace](../../packages/pi-notes/test/workspace.test.ts). Printable input
must reach the editor without triggering a shortcut.
