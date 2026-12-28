# Verify Linux display inhibition and release on D-Bus failure

Some compositors ignore logind idle inhibition. [Display mode](../../packages/pi-caffeinate/src/inhibitors.ts)
also requests a ScreenSaver inhibitor over D-Bus. D-Bus alone does not
guarantee that the system stays awake. Retire the second inhibitor only
if one supported backend reliably prevents both blanking and suspend on
the affected desktops.

[Shutdown](../../packages/pi-caffeinate/src/caffeinate.ts) closes the
session-bus connection even if `UnInhibit` fails. It relies on the
service releasing the inhibition cookie when that connection closes.
Test failed release on a real session bus and verify that the display can
sleep again. Do not reuse the connection across runs unless cookie removal
is guaranteed separately.
