# Replace Imagegen session probes with Pi lifecycle signals

A direct SDK call to `AgentSession.dispose()` invalidates context getters
without emitting `session_shutdown`. An outstanding request may never
return control to the next ownership check. [Imagegen](../../packages/pi-codex-imagegen/src/codex-imagegen.ts)
polls the context only while a flow is active so it can abort owned work.

Remove the poll when all supported SDKs notify extensions of direct disposal
or abort a session signal. Repeat the [SDK test](../../packages/pi-codex-imagegen/test/native-runtime.test.ts)
with a held request that rejects on abort and one that returns a late image.
Neither may write an image or publish a message or status after disposal.

The result renderer also tolerates an unbound `pi.getSettings()`: an
export-only loader can register renderers without starting a session.
Replace the exception check only when the renderer can query settings
availability directly. Verify that rendering without a session still shows
the saved path and does not enable image previews.
