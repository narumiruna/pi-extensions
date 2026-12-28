# Retire the Windows screenshot replacement fallback

Some Windows filesystems reject a rename over an existing screenshot.
[The fallback](../../packages/pi-chrome-devtools/src/screenshot.ts)
rechecks the destination and cancellation before removing the old file
and retrying the rename. A failed retry can leave no screenshot.

Replace this sequence when a single replacement operation works on
supported Windows filesystems. Verify that an existing regular file can
be overwritten and a directory, symlink or target outside the allowed
roots is refused, including when the target changes after a failed rename.
