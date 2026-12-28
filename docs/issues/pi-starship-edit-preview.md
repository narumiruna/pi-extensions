# Retire the chat render guard when native edit previews can be stopped

Pi starts a preview read before executing an edit and exposes no cancellation
handle. A late read can invalidate an obsolete component. [Starship chat](../../packages/pi-starship/src/settings-chat-tools.ts)
forwards redraw requests only for the live row and component.

Remove the guard only when the native component guarantees no more redraws
after disposal or replacement, including an in-flight read. Retain the
draft-only read check and verify [late completion after disposal](../../packages/pi-starship/test/settings-chat-tool-lifecycle.test.ts).
