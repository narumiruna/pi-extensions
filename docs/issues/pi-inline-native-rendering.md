# Check native truncation before simplifying Inline's preview background

[File preview frames](../../packages/pi-inline/src/filelinks.ts) reapply
their background after full SGR resets. Pi TUI 1.12.0 inserts resets around
the ellipsis before padding. Remove the extra styling only if clipped rows
retain the frame background through the ellipsis and padding in all
supported Pi TUI versions. Check both plain and styled Markdown previews.
