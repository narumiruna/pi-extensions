# Retire the managed Chrome de-elevation flag on Windows

When launched from an elevated Windows terminal, Chrome 138 and later
can spawn a non-elevated child and exit immediately. The [launch
watchdog](../../packages/pi-chrome-devtools/src/browser-manager.ts)
then reports a failure even if the new child is healthy. The Windows
launch arguments currently include `--do-not-de-elevate`, so the browser
can retain the launcher's privileges.

Remove the flag when supported browsers no longer relaunch this way or
the manager can track the non-elevated child. Verify startup, browser
identity from the owned child's DevTools announcement, cancellation and
cleanup from elevated and ordinary terminals. Do not accept an unrelated
server on the selected port.
