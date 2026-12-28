# Replace BTW's model-save delay with explicit mount ordering

[The model picker](../../packages/pi-btw/src/menu.ts) defers the settings
write so Pi can mount the loader before a cached write or a synchronous
test double calls `done`. Microtask ordering is not a mount notification.

Remove the extra delay when the host exposes a mount signal or safely
handles early completion. Verify immediate success and failure as well as
disposal during a write. A completed save must not leave the loader
mounted or notify a replacement session.
