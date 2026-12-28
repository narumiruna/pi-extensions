# Use native settings hints when they match Firecrawl key dispatch

[Issue #2352](https://github.com/narumiruna/pi-extensions/issues/2352)
tracks hint suppression on five other screens. [Firecrawl](../../packages/pi-firecrawl/src/settings-ui.ts)
replaces the native hint instead of hiding it. This works because all six
rows fit the list and search is off. `SettingsList` uses the same callback
for scroll and search messages, so changing either condition can replace
those messages with key hints too.

Remove the override and [key probes](../../packages/pi-firecrawl/src/settings-key-hints.ts)
when Pi can show only reachable bindings in dispatch order, including the
wrapper's Ctrl+C close action. Compare the hints with actual dispatch in the
[feedback tests](../../packages/pi-firecrawl/test/ui-feedback.test.ts).
Check legacy and extended inputs, including lock modifiers and equivalent
keypad and shifted keys that Pi normalizes. See [ADR 0045](../adr/0045-tui-input-and-rendered-rows.md).
