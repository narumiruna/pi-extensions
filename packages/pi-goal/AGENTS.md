# Pi Goal Guidelines

## Ownership and recovery

- Treat synchronous event publication as a re-entry point: before changing state or scheduling work, recheck that the same session and Goal still own it.
- Roll back a failed prompt delivery only while it owns the current Goal; a listener can replace the Goal during delivery.
