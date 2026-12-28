# Recheck the LSP diagnostic delays against supported servers

The [built-in adapters](../../packages/pi-lsp/src/adapters.ts) compensate for
different startup behavior. In a fresh client, an empty result can hide a
late error, but a clean file can also produce no notification at all.

- rust-analyzer can return an empty pull result before initial analysis
  publishes diagnostics. Allow up to 5 seconds for a newer push.
- LuaLS and the Dart analysis server can stay silent on clean files. Limit
  the wait for the first push to 3 seconds and 2 seconds respectively.
- Intelephense has published an empty set on `didOpen` followed by errors
  about 0.2–3 seconds later. Wait for 4 seconds of quiet after a publication.

Before reducing or removing a delay, test cold starts with both clean and
invalid files on supported server versions. Record versions and timings.
Change a default only if the normal path reliably returns the final errors
and clean files finish without a timeout. Keep the [client tests](../../packages/pi-lsp/test/lsp-client.test.ts)
for early, late and missing publications and check the [documented defaults](../../packages/pi-lsp/docs/settings.md).
