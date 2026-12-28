# Retire settings row and pointer adapters when native layout supports them

Pi TUI 1.12.0 `SettingsList` clips the cursor prefix and wraps descriptions
at `width - 4`. [Progress](../../packages/pi-progress/src/progress-settings-ui.ts)
and [Inline](../../packages/pi-inline/src/settings-menu.ts) render at least
four cells to locate the selected row before Kit clips the frame. [Files](../../packages/pi-files/src/files-settings.ts)
uses eight cells for the list but the actual width for shortcut input, so
horizontal scrolling keeps the IME cursor visible. Remove those minimums
when all supported versions expose the focused row or preserve it at narrow
widths. Verify the selected row and cursor after resizing to 1–3 columns.

`SettingsList` also retains `mousePressedIndex` when a press ends outside
the list. A later standalone click can activate the previous setting.
Progress and Inline send a replacement press before a click with no owned
press. Files maps visible rows directly without a replacement press. Remove
the synthetic press only when clicks reliably target the displayed row after
an outside release, resize or invalidation. Test both standalone clicks and
press/release/click sequences after a selection redraw.

[Notify](../../packages/pi-notify/src/menu.ts) separately returns no rows
at zero width because Kit reserves a column. Drop that guard only when Kit
itself returns an empty frame at zero width for all the wrapped screens.

Check [Progress pointer routing](../../packages/pi-progress/test/progress-settings-mouse.test.ts),
[Inline settings](../../packages/pi-inline/test/settings-menu.test.ts),
[Files settings](../../packages/pi-files/test/files-settings.test.ts) and
[Notify menus](../../packages/pi-notify/test/menu.test.ts).
