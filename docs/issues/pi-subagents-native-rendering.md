# Check Pi rendering before simplifying Subagents previews

1. Pi's HTML exporter keeps call headers collapsed. [Tool renderers](../../packages/pi-subagents/src/tool-renderers.ts)
   put final arguments in the expandable result instead. Move them back
   only if all supported exporters can expand calls. Verify that pending
   calls, errors and completed results each show arguments once in
   [the host tests](../../packages/pi-subagents/test/tool-rendering-host.test.ts).
2. Pi TUI 1.12.0 inserts ANSI resets around a truncation ellipsis. The
   [widget](../../packages/pi-subagents/src/widget-renderer.ts) strips
   them before applying the callback theme. Remove that step only when
   truncating plain text cannot interrupt the theme. Check long tasks and
   theme changes in [the widget tests](../../packages/pi-subagents/test/widget.test.ts).
