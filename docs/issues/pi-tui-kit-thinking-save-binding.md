# Retire the legacy save binding in Kit's thinking selector

Older Pi hosts used `app.models.save` for both selectors. Pi 1.12.0 defines
`app.thinking.save` separately. Kit still accepts older peers, so the
[selector](../../packages/pi-tui-kit/src/components/pi-selectors.ts) checks
for the definition before falling back. A defined but unbound action must
not pick up the model shortcut.

Remove `legacySaveBinding` when every supported host defines the separate
action. Check both the hint and the returned `saveDefault` intent with
distinct remapped keys, a disabled binding and Ctrl+C. Update the
[Pi 0.85.0 fallback test](../../packages/pi-tui-kit/test/pi-selectors.test.ts)
only when that host is no longer supported.
