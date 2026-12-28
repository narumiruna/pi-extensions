# Check startup timing visibility after Pi reload

Pi 1.12.0 replaces consecutive informational notices. The final `/reload`
notice can hide the timing report. [Sync](../../packages/pi-sync/src/ui/startup-timings-entry.ts)
uses a custom transcript entry in the TUI and a notification in RPC.

Replace the TUI entry only if a supported alternative keeps the report
visible across later notices and reload without adding model context.
Use [the timing tests](../../packages/pi-sync/test/startup-timings-entry.test.ts)
to check both modes and rendering of previously saved entries.
