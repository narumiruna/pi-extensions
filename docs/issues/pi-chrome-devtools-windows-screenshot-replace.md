# Preserve the previous screenshot if Windows replacement fails

On Windows, if the first rename returns `EACCES`, `EEXIST` or `EPERM`,
[`replaceScreenshotFile`](../../packages/pi-chrome-devtools/src/screenshot.ts)
rechecks the destination and cancellation, deletes the existing screenshot
and retries the rename. If that retry fails, the caller removes the temporary
file. Neither screenshot remains at the requested path.

Replace the delete-and-retry fallback with a save that preserves the old
file on failure. Test with an existing screenshot and simulated failures
of both rename attempts. Verify the original bytes survive, the error reaches
the caller and no temporary file remains. Also check successful replacement,
cancellation and rejection of symlinks, directories and paths outside the
allowed roots.
